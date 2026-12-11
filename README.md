# SyncWave

Moves a YouTube playlist to Spotify. You paste a playlist link, and SyncWave finds each song on Spotify and builds a new Spotify playlist with the matches.

Demo video: https://www.youtube.com/watch?v=H2nwC8Jz3JQ

## How it works

A playlist with a few hundred songs takes minutes to process, which is too long for a web request. So the web app only records the job and puts it on a queue; a background worker does the work and writes progress to the database, and the dashboard polls for it.

```text
Browser (dashboard)
   │  1. Log in with Spotify (OAuth)
   │  2. Submit a playlist URL           4. Poll job progress every 2s
   ▼                                        ▲
Next.js API routes ──── save job ────► DynamoDB (jobs + song cache)
   │                                        ▲
   │ 3. send job message                    │ progress, results
   ▼                                        │
AWS SQS queue ──── triggers ────► AWS Lambda worker
                                     │
                                     ├── YouTube Data API: read the playlist
                                     └── Spotify Web API: search songs, create playlist
```

### Matching a song

YouTube titles are messy ("Drake - God's Plan (Official Video) [HD]"), so the worker:

1. **Cleans the title.** Removes labels that don't change the recording, like `(Official Video)` and `[Lyrics]`, plus credits like `(feat. ...)`. Labels that do, like `(Live)` or `(Remix)`, are kept so that version is preferred.
2. **Finds the artist.** Splits `Artist - Song` on the divider. If there's no divider, it uses the channel name when the channel clearly belongs to the artist (`Drake - Topic`, `DrakeVEVO`).
3. **Searches Spotify** for the song and artist and takes the top 10 results.
4. **Scores each result out of 100.** Title similarity is worth up to 50 points, artist similarity up to 30, and a close duration up to 20. Similarity uses edit distance (Levenshtein) after removing punctuation and Spotify suffixes like `- Remastered 2011`. Titles written the wrong way round (`Song - Artist`) are scored both ways.
5. **Rejects other artists' versions.** When the artist is known, a result by a different artist (like a cover) is not a match, however close the title is.
6. **Keeps the best result if it scores at least 35.** Otherwise the song is listed as not found.

Matches scoring 70 or more are cached in DynamoDB by the cleaned artist and title, so popular songs skip the Spotify search next time.

The matching is covered by tests with known answers in `lambda/matching.test.mjs`. Run them with `npm test` (after `npm install` in both the root and `lambda/`).

### When things go wrong

- **Expected failures** (bad URL, private playlist, revoked Spotify access): the job is marked failed with the reason, which the dashboard shows. These are not retried, because they would fail again.
- **Crashes and timeouts**: SQS delivers the message again, up to 3 times, then moves it to the `syncwave-jobs-dlq` dead-letter queue. A redelivered job reuses the Spotify playlist it already created instead of making a duplicate.
- **Spotify rate limits (429)**: the worker waits for the time Spotify asks (`Retry-After`) and retries, up to 5 times.

## Project layout

| Path | What it is |
| --- | --- |
| `app/dashboard/page.tsx` | The dashboard: submit form, job list, progress polling |
| `app/api/auth/spotify/` | Spotify OAuth login and callback |
| `app/api/jobs/submit` | Validates the URL, saves the job, sends it to SQS |
| `app/api/jobs/list`, `app/api/jobs/[jobId]` | Job status for the dashboard |
| `app/api/me` | The signed-in user's Spotify profile |
| `app/lib/spotifyAuth.ts` | Reads the session cookies and refreshes expired Spotify tokens |
| `lambda/index.mjs` | The worker: YouTube fetch, title cleanup, matching, Spotify playlist creation. Its DynamoDB helpers are also used by the web app. |

## Running it locally

You need Node.js 20+, an AWS account, a Spotify developer app and a YouTube Data API key.

### 1. External services

- **Spotify**: create an app at https://developer.spotify.com/dashboard and add `http://127.0.0.1:3000/api/auth/spotify/callback` as a redirect URI.
- **YouTube**: in Google Cloud Console, enable **YouTube Data API v3** and create an API key.
- **AWS** (region `us-east-1`):
  - DynamoDB table `syncwave-jobs`, partition key `jobId` (string), with a global secondary index `spotifyUserId-createdAt-index` (partition key `spotifyUserId`, sort key `createdAt`, both strings).
  - DynamoDB table `syncwave-song-cache`, partition key `youtubeTitle` (string).
  - SQS queue `syncwave-jobs` with a visibility timeout of 360 seconds, and a dead-letter queue `syncwave-jobs-dlq` (max receives: 3).
  - Lambda function on Node.js 22 with handler `index.handler`, a 300-second timeout, the SQS queue as its trigger (batch size 1), and permission to read and write both tables.

### 2. Environment variables

Create `.env.local` in the project root:

```bash
SPOTIFY_CLIENT_ID=...
SPOTIFY_CLIENT_SECRET=...
SPOTIFY_REDIRECT_URI=http://127.0.0.1:3000/api/auth/spotify/callback
AWS_REGION=us-east-1
AWS_ACCESS_KEY_ID=...
AWS_SECRET_ACCESS_KEY=...
AWS_SQS_QUEUE_URL=https://sqs.us-east-1.amazonaws.com/<account-id>/syncwave-jobs
YOUTUBE_API_KEY=...
```

The Lambda needs `SPOTIFY_CLIENT_ID`, `SPOTIFY_CLIENT_SECRET` and `YOUTUBE_API_KEY` set in its own environment variables.

### 3. Run the web app

```bash
npm install
npm run dev
```

Open http://127.0.0.1:3000 and log in with Spotify.

### 4. Deploy the worker

```bash
cd lambda
npm install
zip -r function.zip index.mjs package.json node_modules
aws lambda update-function-code --function-name syncwave-migration-worker --zip-file fileb://function.zip
```

## Known limitations

- One playlist per job.
- Spotify refresh tokens are stored on the job record so the worker can act for the user. They should be encrypted, or deleted when the job finishes.
- When neither the title nor the channel names the artist, matching relies on the title and duration alone, so it's stricter and finds fewer songs.
- The scoring weights and thresholds were tuned by hand. The tests check known cases, but accuracy across real playlists hasn't been measured on a labelled set.
- Mix, Liked Videos and Watch Later playlists can't be read with an API key.
