// Handles login for the website's API routes. Every route starts by calling
// getSpotifyUser to find out who's logged in.
//
// The worker doesn't use any of this. It has no browser cookies, so it uses
// the refresh token saved on the job instead.
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { refreshSpotifyToken } from "@/lambda/index.mjs";

export const ACCESS_TOKEN_COOKIE = "spotify_access_token";
export const REFRESH_TOKEN_COOKIE = "spotify_refresh_token";
export const OAUTH_STATE_COOKIE = "spotify_oauth_state";
const REFRESH_TOKEN_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;

// httpOnly means JavaScript running in the page can't read these cookies,
// so the tokens can't be stolen by a malicious script.
const cookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "lax" as const,
  path: "/",
};

export function accessTokenCookie(token: string, expiresInSeconds: number) {
  return { ...cookieOptions, name: ACCESS_TOKEN_COOKIE, value: token, maxAge: expiresInSeconds };
}

export function refreshTokenCookie(token: string) {
  return {
    ...cookieOptions,
    name: REFRESH_TOKEN_COOKIE,
    value: token,
    maxAge: REFRESH_TOKEN_MAX_AGE_SECONDS,
  };
}

export interface SpotifyUser {
  id: string;
  display_name: string | null;
  images?: { url: string }[];
}

type AuthResult =
  | { user: SpotifyUser; refreshToken: string; error?: never }
  | { error: NextResponse; user?: never; refreshToken?: never };

function unauthorized(message: string) {
  return { error: NextResponse.json({ error: message }, { status: 401 }) };
}

async function fetchSpotifyUser(accessToken: string) {
  return fetch("https://api.spotify.com/v1/me", {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

// Figures out who's logged in by asking Spotify who the access token belongs to.
//
// Access tokens only last an hour. If it's missing or expired, we quietly get
// a new one with the refresh token, so the user never notices.
//
// Routes use it like this. If there's an error, they send it straight back.
//   const auth = await getSpotifyUser();
//   if (auth.error) return auth.error;
export async function getSpotifyUser(): Promise<AuthResult> {
  const cookieStore = await cookies();
  const refreshToken = cookieStore.get(REFRESH_TOKEN_COOKIE)?.value;
  const accessToken = cookieStore.get(ACCESS_TOKEN_COOKIE)?.value;

  if (!refreshToken) {
    return unauthorized("Not authenticated");
  }

  // Try the access token we have first.
  let response = accessToken ? await fetchSpotifyUser(accessToken) : null;

  // No token, or Spotify says it expired, so get a fresh one.
  if (!response || response.status === 401) {
    try {
      const tokens = await refreshSpotifyToken(refreshToken);
      cookieStore.set(accessTokenCookie(tokens.access_token, tokens.expires_in));
      response = await fetchSpotifyUser(tokens.access_token);
    } catch {
      // The refresh token stopped working too, so they need to log in again.
      return unauthorized("Spotify session expired");
    }
  }

  if (!response.ok) {
    return unauthorized("Failed to verify Spotify identity");
  }

  return { user: await response.json(), refreshToken };
}
