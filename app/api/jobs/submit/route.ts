import { NextResponse } from "next/server";
import { createJob } from "@/lambda/index.mjs";
import type { Job } from "@/lambda/index.d.mts";
import { generateJobId } from "@/app/lib/jobId";
import { enqueueJob } from "@/app/lib/sqs";
import { getSpotifyUser } from "@/app/lib/spotifyAuth";

interface SubmitJobRequest {
  playlistUrl?: unknown;
  visibility?: unknown;
}

const MAX_URL_LENGTH = 2048;

// Called when the user submits a playlist link on the dashboard.
//
// This route doesn't do the migration itself, because that takes minutes.
// It saves the job and hands it to the worker through a queue, then answers
// right away. The dashboard then checks back for progress.
export async function POST(req: Request) {
  const auth = await getSpotifyUser();
  if (auth.error) return auth.error;

  let body: SubmitJobRequest;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { playlistUrl } = body;

  // Check the link now, so a typo shows an error straight away instead of
  // turning into a failed job a few seconds later.
  if (
    typeof playlistUrl !== "string" ||
    playlistUrl.length > MAX_URL_LENGTH ||
    !/[?&]list=[^&#]+/.test(playlistUrl)
  ) {
    return NextResponse.json(
      { error: "Enter a YouTube playlist URL (it should contain ?list=...)" },
      { status: 400 }
    );
  }

  // Build the job. It starts out as queued until the worker picks it up.
  const now = new Date().toISOString();
  const job: Job = {
    jobId: generateJobId(),
    type: "PLAYLIST_MIGRATION",
    status: "queued",
    spotifyUserId: auth.user.id,
    // The worker doesn't have the user's browser cookies, so we save their
    // refresh token on the job. That's how the worker can use Spotify for them.
    spotifyRefreshToken: auth.refreshToken,
    displayName: auth.user.display_name ?? undefined,
    playlistUrls: [playlistUrl],
    options: { visibility: body.visibility === "public" ? "public" : "private" },
    progress: { step: "queued", percent: 0 },
    createdAt: now,
    updatedAt: now,
  };

  // This is where the website hands off to the worker. First we save the job
  // so the dashboard can show it, then we put it on the queue, which starts
  // the Lambda.
  try {
    await createJob(job);
    await enqueueJob({
      jobId: job.jobId,
      type: job.type,
      spotifyUserId: job.spotifyUserId,
      playlistUrls: job.playlistUrls,
      options: job.options,
    });
  } catch (error) {
    console.error("Failed to submit job:", error);
    return NextResponse.json({ error: "Failed to submit job" }, { status: 500 });
  }

  // 202 means "accepted, but not finished yet".
  return NextResponse.json({ jobId: job.jobId, status: job.status }, { status: 202 });
}
