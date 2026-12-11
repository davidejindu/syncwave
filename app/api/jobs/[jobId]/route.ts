import { NextResponse } from "next/server";
import { getJob } from "@/lambda/index.mjs";
import { getSpotifyUser } from "@/app/lib/spotifyAuth";
import { toPublicJob } from "@/app/lib/publicJob";

// Returns the status and progress of one job. While a job is running, the
// dashboard calls this every 2 seconds to move the progress bar.
export async function GET(
  _req: Request,
  { params }: { params: Promise<{ jobId: string }> }
) {
  const auth = await getSpotifyUser();
  if (auth.error) return auth.error;

  const { jobId } = await params;
  const job = await getJob(jobId);

  // Users can only see their own jobs. If it's someone else's job we say it
  // doesn't exist, rather than "not allowed", so nobody can find out which job
  // IDs are real by guessing.
  if (!job || job.spotifyUserId !== auth.user.id) {
    return NextResponse.json({ error: "Job not found" }, { status: 404 });
  }

  return NextResponse.json(toPublicJob(job));
}
