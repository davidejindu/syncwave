import { NextResponse } from "next/server";
import { listJobsForUser } from "@/lambda/index.mjs";
import { getSpotifyUser } from "@/app/lib/spotifyAuth";
import { toPublicJob } from "@/app/lib/publicJob";

// Returns all of the logged-in user's jobs, newest first, for the dashboard.
export async function GET() {
  const auth = await getSpotifyUser();
  if (auth.error) return auth.error;

  try {
    const jobs = await listJobsForUser(auth.user.id);

    // Strip out anything private, like the user's Spotify token, before
    // sending the jobs to the browser.
    return NextResponse.json({ jobs: jobs.map(toPublicJob) });
  } catch (error) {
    console.error("Failed to list jobs:", error);
    return NextResponse.json({ error: "Failed to load jobs" }, { status: 500 });
  }
}
