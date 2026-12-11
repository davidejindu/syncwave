import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { accessTokenCookie, OAUTH_STATE_COOKIE, refreshTokenCookie } from "@/app/lib/spotifyAuth";

// Step two of logging in. Spotify sends the user back here after they approve
// SyncWave, along with a one-time code we trade for their tokens.
export async function GET(req: Request) {
  const url = new URL(req.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const expectedState = (await cookies()).get(OAUTH_STATE_COOKIE)?.value;

  if (!code) {
    return NextResponse.json({ error: "Missing code" }, { status: 400 });
  }
  // Make sure this is the same login we started in the login route.
  if (!state || state !== expectedState) {
    return NextResponse.json({ error: "Login state mismatch, please try again" }, { status: 400 });
  }

  // Trade the one-time code for an access token and a refresh token.
  const credentials = Buffer.from(
    `${process.env.SPOTIFY_CLIENT_ID}:${process.env.SPOTIFY_CLIENT_SECRET}`
  ).toString("base64");

  const tokenResponse = await fetch("https://accounts.spotify.com/api/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Authorization: `Basic ${credentials}`,
    },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: process.env.SPOTIFY_REDIRECT_URI!,
    }),
  });

  if (!tokenResponse.ok) {
    console.error("Spotify token exchange failed:", await tokenResponse.text());
    return NextResponse.json({ error: "Spotify login failed" }, { status: 502 });
  }

  const tokens = await tokenResponse.json();

  // Keep both tokens in cookies and send the user to the dashboard. The
  // random login value isn't needed anymore, so we delete it.
  const response = NextResponse.redirect(`${url.origin}/dashboard`);
  response.cookies.set(accessTokenCookie(tokens.access_token, tokens.expires_in));
  response.cookies.set(refreshTokenCookie(tokens.refresh_token));
  response.cookies.delete(OAUTH_STATE_COOKIE);
  return response;
}
