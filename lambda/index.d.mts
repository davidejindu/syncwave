// The worker is plain JavaScript so Lambda can run it without a build step.
// This file describes its types, so the TypeScript website can use it safely.

export type JobStatus = "queued" | "processing" | "completed" | "failed";

export interface JobOptions {
  visibility: "private" | "public";
  maxTracksPerPlaylist?: number;
}

export interface JobResult {
  spotifyPlaylistId: string;
  spotifyPlaylistUrl: string;
  spotifyPlaylistName: string;
  matched: number;
  failed: number;
  failedSongs: string[];
}

// What a job looks like in the database.
export interface Job {
  jobId: string;
  type: "PLAYLIST_MIGRATION";
  status: JobStatus;
  spotifyUserId: string;
  spotifyRefreshToken: string; // lets the worker use Spotify for the user, never sent to the browser
  displayName?: string;
  playlistUrls: string[];
  options: JobOptions;
  progress: {
    step: string;
    percent: number;
  };
  createdAt: string;
  updatedAt: string;
  error?: string;
  spotifyPlaylistId?: string; // saved as soon as the Spotify playlist is created
  spotifyPlaylistUrl?: string;
  result?: JobResult;
}

// The message the website sends to the worker through the queue.
export interface JobMessage {
  jobId: string;
  type: "PLAYLIST_MIGRATION";
  spotifyUserId: string;
  playlistUrls: string[];
  options: JobOptions;
}

export interface NormalizedSong {
  title: string;
  artist: string;
  originalTitle: string;
}

export interface SpotifyCandidate {
  name: string;
  artists: string[];
  durationSeconds: number;
  uri: string;
}

export function createJob(job: Job): Promise<void>;
export function getJob(jobId: string): Promise<Job | null>;
export function listJobsForUser(spotifyUserId: string): Promise<Job[]>;
export function updateJob(jobId: string, fields: Partial<Job>): Promise<void>;
export function refreshSpotifyToken(refreshToken: string): Promise<{
  access_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
  refresh_token?: string;
}>;
export function normalizeYouTubeTitle(title: string): NormalizedSong;
export function artistFromChannel(channel: string): string;
export function matchTrack(
  song: NormalizedSong,
  durationSeconds: number,
  candidates: SpotifyCandidate[]
): { track: SpotifyCandidate | null; score: number };
export function processJob(jobMessage: JobMessage): Promise<void>;
export function handler(event: { Records: Array<{ body: string }> }): Promise<void>;
