// Tests for the song matching, using titles where we know the right answer.
// Run them with "npm test" from the project root.
import { test } from "node:test";
import assert from "node:assert/strict";
import { normalizeYouTubeTitle, artistFromChannel, matchTrack } from "./index.mjs";

// A fake Spotify search result
const track = (name, artists, durationSeconds, uri = name) => ({ name, artists, durationSeconds, uri });

test("splits the artist from the song and removes labels", () => {
  const song = normalizeYouTubeTitle("Drake - God's Plan (Official Video) [HD]");
  assert.equal(song.artist, "Drake");
  assert.equal(song.title, "God's Plan");
});

test("removes featured artists from the title and the artist", () => {
  assert.equal(normalizeYouTubeTitle("Travis Scott - SICKO MODE (feat. Drake)").title, "SICKO MODE");
  assert.equal(normalizeYouTubeTitle("Drake ft. Future - Life Is Good").artist, "Drake");
});

test("keeps labels that mean a different recording", () => {
  assert.equal(normalizeYouTubeTitle("Adele - Hello (Live)").title, "Hello (Live)");
});

test("leaves the artist empty when the title has no divider", () => {
  assert.equal(normalizeYouTubeTitle("God's Plan").artist, "");
});

test("gets the artist from Topic and VEVO channels only", () => {
  assert.equal(artistFromChannel("Drake - Topic"), "Drake");
  assert.equal(artistFromChannel("DrakeVEVO"), "Drake");
  assert.equal(artistFromChannel("Lyrical Lemonade"), "");
});

test("picks the original over a cover", () => {
  const song = normalizeYouTubeTitle("Drake - God's Plan (Official Video)");
  const { track: best } = matchTrack(song, 199, [
    track("God's Plan", ["Piano Covers"], 185, "cover"),
    track("God's Plan", ["Drake"], 198.9, "original"),
  ]);
  assert.equal(best.uri, "original");
});

test("doesn't pick a cover when the original isn't on Spotify", () => {
  const song = normalizeYouTubeTitle("Drake - God's Plan");
  const { track: best } = matchTrack(song, 199, [track("God's Plan", ["Piano Covers"], 199)]);
  assert.equal(best, null);
});

test("handles titles written the wrong way round", () => {
  const song = normalizeYouTubeTitle("God's Plan - Drake");
  const { track: best } = matchTrack(song, 199, [track("God's Plan", ["Drake"], 199, "original")]);
  assert.equal(best.uri, "original");
});

test("ignores punctuation, featured artists and remaster labels on Spotify", () => {
  const song = normalizeYouTubeTitle("The Beatles - Let It Be");
  const { score } = matchTrack(song, 243, [track("Let It Be - Remastered 2009", ["The Beatles"], 243)]);
  assert.equal(score, 100);
});

test("prefers the live version when the video is live", () => {
  const song = normalizeYouTubeTitle("Adele - Hello (Live)");
  const { track: best } = matchTrack(song, 300, [
    track("Hello", ["Adele"], 295, "studio"),
    track("Hello - Live", ["Adele"], 300, "live"),
  ]);
  assert.equal(best.uri, "live");
});

test("matches when Spotify lists the artists separately", () => {
  const song = normalizeYouTubeTitle("Drake, Future - Life Is Good");
  const { track: best } = matchTrack(song, 237, [track("Life Is Good", ["Future", "Drake"], 237, "right")]);
  assert.equal(best.uri, "right");
});

test("doesn't pick a different song by the right artist", () => {
  const song = normalizeYouTubeTitle("Drake - Unreleased Leak 2019");
  const { track: best } = matchTrack(song, 200, [track("Hotline Bling", ["Drake"], 205)]);
  assert.equal(best, null);
});

test("matches when Spotify adds extra words to the name", () => {
  const song = normalizeYouTubeTitle("Ellie Goulding - Love Me Like You Do");
  const name = 'Love Me Like You Do - From "Fifty Shades Of Grey"';
  const { track: best } = matchTrack(song, 250, [track(name, ["Ellie Goulding"], 252, "right")]);
  assert.equal(best.uri, "right");
});

test("needs the length to match when there's no artist", () => {
  const song = normalizeYouTubeTitle("Intro");
  assert.equal(matchTrack(song, 90, [track("Intro", ["The xx"], 128)]).track, null);
  assert.equal(matchTrack(song, 128, [track("Intro", ["The xx"], 128, "right")]).track.uri, "right");
});

test("reports not found when nothing is close", () => {
  const song = normalizeYouTubeTitle("Some Artist - Some Song");
  assert.equal(matchTrack(song, 200, [track("Completely Different", ["Nobody"], 90)]).track, null);
  assert.equal(matchTrack(song, 200, []).track, null);
});
