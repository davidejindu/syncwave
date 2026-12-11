// This is the SyncWave worker. It runs on AWS Lambda, separate from the website.
//
// The website handles the user. It logs them in, takes the playlist link and
// shows progress, and it has to respond quickly. This worker does the slow
// part, which is searching Spotify for every song. That can take minutes, so it
// can't happen inside a web request.
//
// The two halves never talk to each other directly. The website saves the job
// in DynamoDB and drops a message on an SQS queue. SQS starts this Lambda with
// that message. The worker writes its progress back to DynamoDB, and the
// dashboard reads it from there.
//
// The website also imports the job database functions from this file, so both
// halves read and write jobs the same way.

import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import {
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";

const JOBS_TABLE = "syncwave-jobs";
const JOBS_BY_USER_INDEX = "spotifyUserId-createdAt-index";
const SONG_CACHE_TABLE = "syncwave-song-cache";

// Each Spotify result gets a score out of 100. The title is worth up to 50,
// the artist up to 30, and a matching song length up to 20.
const TITLE_WEIGHT = 50;
const ARTIST_WEIGHT = 30;

// Anything scoring under 35 counts as not found. I'd rather leave a song out
// than add the wrong one.
const MIN_MATCH_SCORE = 35;

// Only matches we're really sure about get saved for next time.
const CACHE_MIN_SCORE = 70;

// When we know the artist, the Spotify track's artist has to be at least this
// close. This stops a cover with the same song name from being picked when
// the original isn't on Spotify.
const MIN_ARTIST_SIMILARITY = 0.5;

// Same idea for the song name. Without this, a different song by the right
// artist with a similar length could still score high enough to be picked.
const MIN_TITLE_SIMILARITY = 0.5;

const DEFAULT_MAX_TRACKS = 500;
const SPOTIFY_MAX_RETRIES = 5;
const SPOTIFY_TRACKS_PER_REQUEST = 100; // Spotify won't take more than 100 at once
const DELAY_BETWEEN_SEARCHES_MS = 100; // a short pause so Spotify doesn't rate limit us

// The document client lets us save plain JavaScript objects. AWS settings come
// from the environment, so this works both on Lambda and locally.
const docClient = DynamoDBDocumentClient.from(new DynamoDBClient({}));

// Jobs

async function createJob(job) {
  await docClient.send(new PutCommand({ TableName: JOBS_TABLE, Item: job }));
}

async function getJob(jobId) {
  const result = await docClient.send(
    new GetCommand({ TableName: JOBS_TABLE, Key: { jobId } })
  );
  return result.Item ?? null;
}

// Gets all of a user's jobs, newest first. The table is organized by job ID,
// so looking jobs up by user needs a second index on the user ID.
async function listJobsForUser(spotifyUserId) {
  const result = await docClient.send(
    new QueryCommand({
      TableName: JOBS_TABLE,
      IndexName: JOBS_BY_USER_INDEX,
      KeyConditionExpression: "spotifyUserId = :userId",
      ExpressionAttributeValues: { ":userId": spotifyUserId },
      ScanIndexForward: false,
    })
  );
  return result.Items ?? [];
}

// Changes only the fields you pass in and leaves the rest of the job alone.
async function updateJob(jobId, fields) {
  const keys = Object.keys(fields);

  // DynamoDB wants a little template like "SET #status = :status" plus what
  // each placeholder stands for. Using placeholders also avoids problems with
  // words DynamoDB reserves, like "status".
  await docClient.send(
    new UpdateCommand({
      TableName: JOBS_TABLE,
      Key: { jobId },
      UpdateExpression: "SET " + keys.map(key => `#${key} = :${key}`).join(", "),
      ExpressionAttributeNames: Object.fromEntries(keys.map(key => [`#${key}`, key])),
      ExpressionAttributeValues: Object.fromEntries(keys.map(key => [`:${key}`, fields[key]])),
    })
  );
}

// Updates the progress bar text and percentage the dashboard shows.
async function setProgress(jobId, step, percent) {
  await updateJob(jobId, {
    status: "processing",
    progress: { step, percent },
    updatedAt: new Date().toISOString(),
  });
}

// Song cache

// The cache remembers which Spotify track a song matched, so popular songs
// don't need to be searched again in later migrations. The key is the cleaned
// "artist - title", so the same song uploaded by different channels still hits.

async function getCachedMatch(youtubeTitle) {
  try {
    const result = await docClient.send(
      new GetCommand({
        TableName: SONG_CACHE_TABLE,
        Key: { youtubeTitle: youtubeTitle.toLowerCase() },
      })
    );
    return result.Item?.spotifyUri ?? null;
  } catch (error) {
    // The cache is just a speed-up. If it breaks we search Spotify like normal.
    console.error("Cache read failed:", error);
    return null;
  }
}

async function setCachedMatch(youtubeTitle, track) {
  try {
    await docClient.send(
      new PutCommand({
        TableName: SONG_CACHE_TABLE,
        Item: {
          youtubeTitle: youtubeTitle.toLowerCase(),
          spotifyUri: track.uri,
          spotifyName: track.name,
          spotifyArtists: track.artists,
          cachedAt: new Date().toISOString(),
        },
      })
    );
  } catch (error) {
    // Same idea here, a failed cache write shouldn't fail the whole job.
    console.error("Cache write failed:", error);
  }
}

// YouTube

// Every YouTube request goes through here so errors are handled the same way.
async function youtubeGet(endpoint, params) {
  const url = new URL(`https://www.googleapis.com/youtube/v3/${endpoint}`);
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  url.searchParams.set("key", process.env.YOUTUBE_API_KEY);

  const response = await fetch(url);

  if (!response.ok) {
    // YouTube explains what went wrong in the response body, like
    // quotaExceeded or ACCESS_DENIED. We put that in the error message so
    // the dashboard shows the real reason instead of a vague one.
    let reason = "";
    try {
      const body = await response.json();
      const code = body.error?.details?.find(d => d.reason)?.reason
        ?? body.error?.errors?.[0]?.reason;
      reason = [code, body.error?.message].filter(Boolean).join(" - ");
    } catch {
      // The body wasn't JSON, so we just report the status code.
    }
    throw new Error(
      `YouTube API ${endpoint} failed (${response.status})${reason ? `: ${reason}` : ""}`
    );
  }

  return response.json();
}

// Reads a whole playlist and returns its title plus every video's title and length.
async function fetchYouTubePlaylist(playlistUrl) {
  const playlistId = extractPlaylistId(playlistUrl);
  if (!playlistId) {
    throw new Error("Invalid YouTube playlist URL");
  }
  if (!process.env.YOUTUBE_API_KEY) {
    throw new Error("YOUTUBE_API_KEY not configured");
  }

  // First get the playlist itself, mainly for its name.
  const playlistData = await youtubeGet("playlists", { part: "snippet", id: playlistId });

  // Private playlists come back empty. So do Mix, Liked Videos and Watch
  // Later, because those can't be read with an API key.
  if (!playlistData.items?.length) {
    throw new Error(
      "Playlist not found or is private (Mix, Liked Videos and Watch Later playlists can't be read)"
    );
  }

  const videos = [];
  let pageToken;

  // YouTube gives us the videos 50 at a time. Each page only has video IDs,
  // so we make a second request for those videos' titles and lengths. When
  // there's no next page token we've reached the end.
  do {
    const params = { part: "contentDetails", playlistId, maxResults: "50" };
    if (pageToken) {
      params.pageToken = pageToken;
    }
    const page = await youtubeGet("playlistItems", params);

    const videoIds = (page.items ?? [])
      .map(item => item.contentDetails?.videoId)
      .filter(Boolean);

    if (videoIds.length > 0) {
      const details = await youtubeGet("videos", {
        part: "contentDetails,snippet",
        id: videoIds.join(","),
      });

      // Deleted and private videos just don't show up here, so they get skipped.
      for (const video of details.items ?? []) {
        videos.push({
          title: video.snippet.title,
          channel: video.snippet.channelTitle ?? "",
          videoId: video.id,
          duration: parseISO8601Duration(video.contentDetails.duration),
        });
      }
    }

    pageToken = page.nextPageToken;
  } while (pageToken);

  return { title: playlistData.items[0].snippet.title, videos };
}

// Pulls the playlist ID out of a link. For "youtube.com/playlist?list=PL123&si=abc"
// that's "PL123".
function extractPlaylistId(url) {
  const match = url.match(/[?&]list=([^&#]+)/);
  return match ? match[1] : null;
}

// YouTube writes lengths like "PT3M45S", which means 3 minutes 45 seconds.
// This turns that into plain seconds.
function parseISO8601Duration(duration) {
  const match = duration.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!match) return 0;

  const [hours, minutes, seconds] = match.slice(1).map(n => parseInt(n ?? "0", 10));
  return hours * 3600 + minutes * 60 + seconds;
}

// Cleaning up titles

// Labels people put in video titles that say nothing about which recording it
// is, like "(Official Video)" or "[Lyrics]". These get removed.
//
// Labels like "(Live)" or "(Remix)" are left in on purpose. Those are
// different recordings, so we search for them and prefer them when Spotify
// has them.
const TITLE_LABELS = [
  "official video", "official audio", "official music video", "official 4k video",
  "official lyric video", "official visualizer", "lyric video", "music video",
  "video", "audio", "lyrics", "hd", "4k", "visualizer", "visualiser",
  "explicit", "clean", "remaster", "remastered",
];

// Makes sure any special regex characters in a label match as normal text.
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Matches any of the labels above when they're inside round or square brackets.
const LABEL_PATTERN = new RegExp(
  `[(\\[](?:${TITLE_LABELS.map(escapeRegExp).join("|")})[)\\]]`,
  "gi"
);

// Matches credits like "(feat. Drake)" or "[prod. by Metro Boomin]".
const CREDIT_PATTERN = /[(\[](?:ft\.|feat\.|featuring|prod\. by)[^)\]]*[)\]]/gi;

// Most music videos are titled "Artist - Song". These are the dashes and
// dividers people actually use between the two.
const ARTIST_SEPARATORS = [" - ", " – ", " — ", ": ", " | "];

// Spotify adds things like " - Remastered 2011" to track names. We drop those
// before comparing, since it's the same song.
const SPOTIFY_REMASTER_PATTERN = / - [^-]*remaster[^-]*$/i;

// "Drake ft. Future" in the artist part of a title. We only keep "Drake".
const ARTIST_FEATURE_PATTERN = /\s+(?:ft\.?|feat\.?|featuring)\s+.*$/i;

// Turns a messy video title into a clean artist and song name to search with.
// "Drake - God's Plan (Official Video)" becomes artist "Drake" and title "God's Plan".
function normalizeYouTubeTitle(originalTitle) {
  const cleaned = originalTitle
    .replace(LABEL_PATTERN, "")
    .replace(CREDIT_PATTERN, "")
    .replace(/\s+/g, " ")
    .trim();

  // Whatever comes before the first divider is the artist. If the song name
  // itself has a divider in it, we join those pieces back together.
  for (const separator of ARTIST_SEPARATORS) {
    if (cleaned.includes(separator)) {
      const [artist, ...rest] = cleaned.split(separator);
      return {
        artist: artist.replace(ARTIST_FEATURE_PATTERN, "").trim(),
        title: rest.join(separator).trim(),
        originalTitle,
      };
    }
  }

  // No divider means the title alone doesn't tell us the artist.
  return { artist: "", title: cleaned, originalTitle };
}

// Some YouTube channels clearly belong to the artist. YouTube's auto-generated
// music channels are named "Drake - Topic", and label channels "DrakeVEVO".
// For those we can use the channel name as the artist. Any other channel name
// could be anyone, like a fan or a lyrics channel, so we don't guess.
function artistFromChannel(channel) {
  const topic = channel.match(/^(.+) - Topic$/);
  if (topic) return topic[1].trim();

  const vevo = channel.match(/^(.+?)\s*VEVO$/i);
  if (vevo) return vevo[1].trim();

  return "";
}

// Puts text into a plain form for comparing. Lowercase, no credits, no
// punctuation. That way "God's Plan" and "Gods Plan" are equal, and so are
// "Song (Live)" and Spotify's "Song - Live".
function comparable(text) {
  return text
    .replace(SPOTIFY_REMASTER_PATTERN, "")
    .replace(CREDIT_PATTERN, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Spotify

// Spotify access tokens only last an hour. The refresh token we saved at login
// gets us a new one. The website uses this too.
async function refreshSpotifyToken(refreshToken) {
  // Spotify knows it's our app from the client ID and secret, sent together.
  const credentials = Buffer.from(
    `${process.env.SPOTIFY_CLIENT_ID}:${process.env.SPOTIFY_CLIENT_SECRET}`
  ).toString("base64");

  const response = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${credentials}`,
    },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken }),
  });

  if (!response.ok) {
    throw new Error(`Failed to refresh Spotify token (${response.status})`);
  }

  return response.json();
}

// Every Spotify request goes through here. If Spotify says we're going too
// fast, or has a temporary problem on its end, we wait and try again.
async function spotifyFetch(url, accessToken, options = {}) {
  const request = {
    ...options,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      "Content-Type": "application/json",
    },
  };

  for (let attempt = 0; ; attempt++) {
    const response = await fetch(url, request);

    // 429 means slow down, and anything in the 500s is Spotify's own problem.
    // Anything else, good or bad, goes straight back to the caller.
    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt >= SPOTIFY_MAX_RETRIES) {
      return response;
    }

    // Spotify usually tells us how many seconds to wait. If it doesn't, we
    // wait a little longer each time, 1 second, then 2, then 4 and so on.
    const retryAfterSeconds = Number(response.headers.get("retry-after"));
    const waitMs = retryAfterSeconds > 0 ? retryAfterSeconds * 1000 : 1000 * 2 ** attempt;

    console.warn(`Spotify returned ${response.status}, retrying in ${waitMs}ms`);
    await sleep(waitMs);
  }
}

// Searches Spotify and returns the top 10 tracks, keeping only what we need to compare them.
async function searchSpotifyTracks(query, accessToken) {
  const params = new URLSearchParams({ q: query, type: "track", limit: "10" });
  const response = await spotifyFetch(`https://api.spotify.com/v1/search?${params}`, accessToken);

  if (!response.ok) {
    throw new Error(`Spotify search failed (${response.status})`);
  }

  const data = await response.json();

  return data.tracks.items.map(track => ({
    name: track.name,
    artists: track.artists.map(artist => artist.name),
    durationSeconds: track.duration_ms / 1000,
    uri: track.uri,
  }));
}

async function createSpotifyPlaylist(userId, name, description, isPublic, accessToken) {
  const response = await spotifyFetch(
    `https://api.spotify.com/v1/users/${encodeURIComponent(userId)}/playlists`,
    accessToken,
    { method: "POST", body: JSON.stringify({ name, description, public: isPublic }) }
  );

  if (!response.ok) {
    throw new Error(`Failed to create Spotify playlist (${response.status})`);
  }

  const data = await response.json();
  return { id: data.id, url: data.external_urls.spotify };
}

// Adds the songs 100 at a time, since that's the most Spotify allows per request.
async function addTracksToPlaylist(playlistId, trackUris, accessToken) {
  for (let i = 0; i < trackUris.length; i += SPOTIFY_TRACKS_PER_REQUEST) {
    const response = await spotifyFetch(
      `https://api.spotify.com/v1/playlists/${playlistId}/tracks`,
      accessToken,
      {
        method: "POST",
        body: JSON.stringify({ uris: trackUris.slice(i, i + SPOTIFY_TRACKS_PER_REQUEST) }),
      }
    );

    if (!response.ok) {
      throw new Error(`Failed to add tracks to playlist (${response.status})`);
    }
  }
}

// Matching

// Scores every Spotify result against the YouTube song and keeps the best one.
// If even the best one scores too low, we say the song wasn't found.
function matchTrack(song, durationSeconds, candidates) {
  let best = { track: null, score: 0 };

  for (const candidate of candidates) {
    let score = scoreCandidate(song.title, song.artist, durationSeconds, candidate);

    // Some uploads are titled the wrong way round, "Song - Artist". We try
    // that reading too and keep whichever scores higher.
    if (song.artist) {
      const flipped = scoreCandidate(song.artist, song.title, durationSeconds, candidate);
      score = Math.max(score, flipped);
    }

    if (score > best.score) {
      best = { track: candidate, score };
    }
  }

  return best.score >= MIN_MATCH_SCORE ? best : { track: null, score: best.score };
}

// Scores one Spotify track out of 100 for one reading of the YouTube title.
// A score of 0 means it's ruled out completely.
function scoreCandidate(title, artist, durationSeconds, candidate) {
  // The song name has to be close. Spotify sometimes adds extra words, like
  // "Love Me Like You Do - From Fifty Shades Of Grey", so a name that contains
  // ours counts as close enough too.
  const titleSimilarity = similarity(title, candidate.name);
  if (titleSimilarity < MIN_TITLE_SIMILARITY && !containsName(candidate.name, title)) {
    return 0;
  }

  let score = titleSimilarity * TITLE_WEIGHT;
  const lengthScore = durationScore(Math.abs(durationSeconds - candidate.durationSeconds));

  // Without an artist we only have the title and length to go on, so the best
  // possible score is 70. That makes us stricter when we know less.
  if (artist) {
    // Songs can have several artists, so we use whichever one is closest.
    const artistScores = candidate.artists.map(name => artistSimilarity(artist, name));
    const bestArtist = Math.max(0, ...artistScores);

    // If none of the artists are close, it's someone else's song with the
    // same name, like a cover. That's not a match at all.
    if (bestArtist < MIN_ARTIST_SIMILARITY) {
      return 0;
    }
    score += bestArtist * ARTIST_WEIGHT;
  } else if (lengthScore === 0) {
    // With no artist to check, the length has to roughly match too. Lots of
    // different songs are called "Intro".
    return 0;
  }

  return score + lengthScore;
}

// True if one name is found inside the other, after putting both in plain form.
// Very short names like "X" would be found inside almost anything, so they don't count.
function containsName(a, b) {
  const x = comparable(a);
  const y = comparable(b);
  const shorter = x.length < y.length ? x : y;
  const longer = x.length < y.length ? y : x;
  return shorter.length >= 3 && longer.includes(shorter);
}

// Like similarity, but if one name contains the other it counts as a full
// match. A title might say "Drake, Future" when Spotify lists "Drake" and
// "Future" as separate artists.
function artistSimilarity(a, b) {
  return containsName(a, b) ? 1 : similarity(a, b);
}

// The closer the lengths, the more points. Music videos often have an intro
// or outro, so we allow some difference before giving zero.
function durationScore(differenceSeconds) {
  if (differenceSeconds <= 2) return 20;
  if (differenceSeconds <= 5) return 15;
  if (differenceSeconds <= 10) return 10;
  if (differenceSeconds <= 30) return 5;
  return 0;
}

// How alike two strings are, from 0 to 1, after putting both in plain form.
// "God's Plan" and "Gods Plan" become the same text, so they score 1.
// "gods plan" and "good plan" are one letter apart out of 9, so about 0.89.
function similarity(a, b) {
  a = comparable(a);
  b = comparable(b);
  const longerLength = Math.max(a.length, b.length);
  if (longerLength === 0) return 1;
  return (longerLength - levenshteinDistance(a, b)) / longerLength;
}

// Counts the fewest single-letter changes to turn one string into the other,
// where a change is adding, removing or swapping a letter.
// It fills in a grid row by row, and only keeps the last row to save memory.
function levenshteinDistance(a, b) {
  let previousRow = Array.from({ length: b.length + 1 }, (_, j) => j);

  for (let i = 1; i <= a.length; i++) {
    const currentRow = [i];
    for (let j = 1; j <= b.length; j++) {
      const replaceCost = a[i - 1] === b[j - 1] ? 0 : 1;
      currentRow[j] = Math.min(
        previousRow[j - 1] + replaceCost, // swap the letter, or keep it if it's the same
        previousRow[j] + 1, // remove a letter
        currentRow[j - 1] + 1 // add a letter
      );
    }
    previousRow = currentRow;
  }

  return previousRow[b.length];
}

// Finds the Spotify version of one YouTube video, or returns null if there's
// no good match.
async function findSpotifyTrack(video, accessToken) {
  const song = normalizeYouTubeTitle(video.title);

  // If the title doesn't say who the artist is, the channel might.
  if (!song.artist) {
    song.artist = artistFromChannel(video.channel);
  }

  // We only use the cache when we know the artist. Plenty of different songs
  // share a title like "Intro", so a title on its own isn't safe to look up.
  const cacheKey = song.artist ? `${comparable(song.artist)} - ${comparable(song.title)}` : null;

  if (cacheKey) {
    const cachedUri = await getCachedMatch(cacheKey);
    if (cachedUri) {
      return { uri: cachedUri, fromCache: true };
    }
  }

  const query = song.artist ? `${song.title} ${song.artist}` : song.title;
  const candidates = await searchSpotifyTracks(query, accessToken);
  await sleep(DELAY_BETWEEN_SEARCHES_MS);

  const { track, score } = matchTrack(song, video.duration, candidates);
  if (!track) {
    console.log(`No match: "${video.title}" (best score ${score.toFixed(0)})`);
    return null;
  }

  // Only save matches we're confident in, so a wrong guess doesn't get reused.
  if (cacheKey && score >= CACHE_MIN_SCORE) {
    await setCachedMatch(cacheKey, track);
  }

  return { uri: track.uri, fromCache: false };
}

// Running a job

// Runs one migration from start to finish. If anything in here throws, the
// handler at the bottom catches it and marks the job as failed.
async function processJob(jobMessage) {
  const { jobId, spotifyUserId, playlistUrls, options = {} } = jobMessage;

  // Load the job the website saved when the user hit submit.
  const job = await getJob(jobId);
  if (!job) {
    throw new Error("Job not found");
  }

  // SQS can occasionally deliver the same job twice, for example after a
  // timeout. If it's already done, there's nothing to do.
  if (job.status === "completed" || job.status === "failed") {
    console.log(`Job ${jobId} is already ${job.status}, skipping`);
    return;
  }

  if (!job.spotifyRefreshToken) {
    throw new Error("Job is missing Spotify credentials");
  }

  // Read the YouTube playlist.
  await setProgress(jobId, "reading YouTube playlist", 5);

  const youtubePlaylist = await fetchYouTubePlaylist(playlistUrls[0]);
  const videos = youtubePlaylist.videos.slice(0, options.maxTracksPerPlaylist ?? DEFAULT_MAX_TRACKS);
  console.log(`Job ${jobId}: ${videos.length} videos in "${youtubePlaylist.title}"`);

  // The worker isn't running in the user's browser, so it has no login cookies.
  // It uses the refresh token saved on the job to act for the user.
  const { access_token: accessToken } = await refreshSpotifyToken(job.spotifyRefreshToken);

  // The new playlist gets a name like "Road Trip (from YouTube - Dec 10)".
  const today = new Date().toLocaleDateString("en-US", { month: "short", day: "numeric" });
  const playlistName = `${youtubePlaylist.title} (from YouTube - ${today})`;

  // If this job ran before and crashed partway through, the playlist already
  // exists. Reuse it so the user doesn't end up with two.
  let spotifyPlaylist;
  if (job.spotifyPlaylistId && job.spotifyPlaylistUrl) {
    spotifyPlaylist = { id: job.spotifyPlaylistId, url: job.spotifyPlaylistUrl };
  } else {
    spotifyPlaylist = await createSpotifyPlaylist(
      spotifyUserId,
      playlistName,
      `Migrated from YouTube playlist: ${youtubePlaylist.title}`,
      options.visibility === "public",
      accessToken
    );

    // Save it right away, so a retry after a crash can find it.
    await updateJob(jobId, {
      spotifyPlaylistId: spotifyPlaylist.id,
      spotifyPlaylistUrl: spotifyPlaylist.url,
    });
  }

  // Now go through the videos one at a time and find each one on Spotify.
  const matchedUris = [];
  const unmatchedTitles = [];
  let cacheHits = 0;

  for (const [i, video] of videos.entries()) {
    // Matching fills the progress bar from 10% to 90%.
    const percent = 10 + Math.floor((i / videos.length) * 80);
    await setProgress(jobId, `matching songs (${i + 1}/${videos.length})`, percent);

    const match = await findSpotifyTrack(video, accessToken);
    if (match) {
      matchedUris.push(match.uri);
      if (match.fromCache) cacheHits++;
    } else {
      unmatchedTitles.push(video.title);
    }
  }

  // Add everything we found to the playlist.
  if (matchedUris.length > 0) {
    await setProgress(jobId, "adding songs to Spotify", 90);
    await addTracksToPlaylist(spotifyPlaylist.id, matchedUris, accessToken);
  }

  // Save the results so the dashboard can show them, including the songs we
  // couldn't find.
  await updateJob(jobId, {
    status: "completed",
    progress: { step: "done", percent: 100 },
    result: {
      spotifyPlaylistId: spotifyPlaylist.id,
      spotifyPlaylistUrl: spotifyPlaylist.url,
      spotifyPlaylistName: playlistName,
      matched: matchedUris.length,
      failed: unmatchedTitles.length,
      failedSongs: unmatchedTitles,
    },
    updatedAt: new Date().toISOString(),
  });

  console.log(
    `Job ${jobId} done: ${matchedUris.length}/${videos.length} matched, ${cacheHits} from cache`
  );
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// Lambda entry point

// AWS calls this whenever a job arrives on the queue.
async function handler(event) {
  for (const record of event.Records) {
    // The message body is the job the website sent from app/lib/sqs.ts.
    const jobMessage = JSON.parse(record.body);
    console.log(`Processing job ${jobMessage.jobId}`);

    try {
      await processJob(jobMessage);
    } catch (error) {
      // Save the reason on the job so the user sees it on the dashboard.
      //
      // We don't throw the error again on purpose. That tells SQS the job was
      // handled, so it won't retry it. Most failures, like a bad link or a
      // private playlist, would just fail again anyway. If the worker actually
      // crashes or times out, SQS does retry, up to 3 times.
      console.error(`Job ${jobMessage.jobId} failed:`, error);
      await updateJob(jobMessage.jobId, {
        status: "failed",
        error: error.message || "Unknown error",
        updatedAt: new Date().toISOString(),
      });
    }
  }
}

// The website uses the job functions and refreshSpotifyToken. AWS calls handler.
export {
  createJob,
  getJob,
  listJobsForUser,
  updateJob,
  refreshSpotifyToken,
  normalizeYouTubeTitle,
  artistFromChannel,
  matchTrack,
  processJob,
  handler,
};
