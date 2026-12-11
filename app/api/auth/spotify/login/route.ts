import { randomBytes } from "crypto";
import { NextResponse } from "next/server";
import { OAUTH_STATE_COOKIE } from "@/app/lib/spotifyAuth";

// The permissions we ask for. We need to read the user's playlists and create new ones.
const SCOPES = ["playlist-read-private", "playlist-modify-private", "playlist-modify-public"];

// Step one of logging in. This sends the user to Spotify, where they approve
// SyncWave. Spotify then sends them back to the callback route.
export async function GET() {
  // A random value we send to Spotify and also keep in a cookie. When the user
  // comes back, the callback checks the two match. That way nobody can trick
  // someone's browser into finishing a login we never started.
  const state = randomBytes(16).toString("hex");

  const params = new URLSearchParams({
    response_type: "code",
    client_id: process.env.SPOTIFY_CLIENT_ID!,
    scope: SCOPES.join(" "),
    redirect_uri: process.env.SPOTIFY_REDIRECT_URI!,
    state,
  });

  // Send them to Spotify and remember the random value for the callback to check.
  const response = NextResponse.redirect(`https://accounts.spotify.com/authorize?${params}`);
  response.cookies.set(OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 10, // they have 10 minutes to finish logging in
  });
  return response;
}
