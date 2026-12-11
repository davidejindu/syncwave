import { NextResponse } from "next/server";
import { getSpotifyUser } from "@/app/lib/spotifyAuth";

// Returns the logged-in user's Spotify profile. The dashboard calls this
// first to show their name and picture, and to find out if they're logged in.
export async function GET() {
  // If they're not logged in, this sends back an error and the dashboard
  // takes them to the Spotify login page.
  const auth = await getSpotifyUser();
  if (auth.error) return auth.error;

  return NextResponse.json(auth.user);
}
