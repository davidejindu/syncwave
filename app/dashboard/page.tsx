"use client";

import { useCallback, useEffect, useState, type CSSProperties, type FormEvent } from "react";
import type { PublicJob } from "@/app/lib/publicJob";
import type { SpotifyUser } from "@/app/lib/spotifyAuth";

const POLL_INTERVAL_MS = 2000;
const LOGIN_URL = "/api/auth/spotify/login";

const colors = {
  green: "#1DB954",
  orange: "#FFA500",
  red: "#FF4444",
  muted: "#888",
  faint: "#666",
  border: "#333",
  panel: "#1a1a1a",
  page: "#0a0a0a",
};

const statusColors: Record<PublicJob["status"], string> = {
  queued: colors.muted,
  processing: colors.orange,
  completed: colors.green,
  failed: colors.red,
};

const pageStyle: CSSProperties = {
  padding: "2rem",
  maxWidth: "1200px",
  margin: "0 auto",
  fontFamily: "system-ui, -apple-system, sans-serif",
  backgroundColor: colors.page,
  minHeight: "100vh",
  color: "#fff",
};

const panelStyle: CSSProperties = {
  backgroundColor: colors.panel,
  border: `1px solid ${colors.border}`,
  borderRadius: "8px",
  padding: "1.5rem",
};

const greenButtonStyle: CSSProperties = {
  display: "inline-block",
  backgroundColor: colors.green,
  color: "#fff",
  padding: "0.75rem 1.5rem",
  borderRadius: "24px",
  border: "none",
  textDecoration: "none",
  fontWeight: "bold",
};

function messageBoxStyle(color: string, background: string): CSSProperties {
  return {
    padding: "0.75rem 1rem",
    backgroundColor: background,
    border: `1px solid ${color}`,
    borderRadius: "4px",
    color,
    fontSize: "0.9rem",
  };
}

// A small helper for calling our own API. If the user isn't logged in, it
// sends them to the Spotify login page.
async function fetchApi<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "include", ...init });

  if (res.status === 401) {
    window.location.href = LOGIN_URL;
    throw new Error("Redirecting to login");
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

function StatCard({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div style={{ ...panelStyle, borderLeft: `4px solid ${color}` }}>
      <div style={{ fontSize: "2.5rem", fontWeight: "bold", marginBottom: "0.5rem" }}>
        {value}
      </div>
      <div style={{ color: colors.muted, fontSize: "0.9rem", textTransform: "uppercase" }}>
        {label}
      </div>
    </div>
  );
}

function JobCard({ job }: { job: PublicJob }) {
  const smallMuted: CSSProperties = { color: colors.muted, fontSize: "0.9rem" };

  return (
    <div style={panelStyle}>
      <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "1rem" }}>
        <span style={{ fontWeight: "bold", fontSize: "1.1rem", color: statusColors[job.status] }}>
          {job.status.toUpperCase()}
        </span>
        <span style={{ color: colors.muted, fontSize: "0.85rem", fontFamily: "monospace" }}>
          {job.jobId}
        </span>
      </div>

      {(job.status === "queued" || job.status === "processing") && (
        <div>
          <div
            style={{
              height: "8px",
              backgroundColor: colors.border,
              borderRadius: "4px",
              overflow: "hidden",
              marginBottom: "0.5rem",
            }}
          >
            <div
              style={{
                height: "100%",
                width: `${job.progress.percent}%`,
                backgroundColor: colors.green,
                transition: "width 0.3s ease",
              }}
            />
          </div>
          <div style={smallMuted}>
            {job.progress.step} - {job.progress.percent}%
          </div>
        </div>
      )}

      {job.status === "completed" && job.result && <JobResult result={job.result} />}

      {job.status === "failed" && (
        <div style={messageBoxStyle(colors.red, "#2a1515")}>
          Error: {job.error || "Unknown error"}
        </div>
      )}

      <div
        style={{
          marginTop: "1rem",
          paddingTop: "1rem",
          borderTop: `1px solid ${colors.border}`,
          display: "flex",
          justifyContent: "space-between",
          color: colors.faint,
          fontSize: "0.85rem",
        }}
      >
        <span>Created: {new Date(job.createdAt).toLocaleString()}</span>
        <span>Updated: {new Date(job.updatedAt).toLocaleString()}</span>
      </div>
    </div>
  );
}

function JobResult({ result }: { result: NonNullable<PublicJob["result"]> }) {
  const total = result.matched + result.failed;
  const matchRate = total > 0 ? Math.round((result.matched / total) * 100) : 0;
  const smallMuted: CSSProperties = { color: colors.muted, fontSize: "0.9rem" };

  return (
    <div>
      <div style={{ fontSize: "1.1rem", fontWeight: "bold", marginBottom: "0.75rem" }}>
        {result.spotifyPlaylistName}
      </div>
      <div style={{ display: "flex", gap: "1.5rem", marginBottom: "1rem" }}>
        <span style={smallMuted}>{result.matched} matched</span>
        <span style={smallMuted}>{result.failed} not found</span>
        <span style={smallMuted}>{matchRate}% match rate</span>
      </div>

      {result.failedSongs.length > 0 && (
        <details style={{ ...smallMuted, marginBottom: "1rem" }}>
          <summary style={{ cursor: "pointer" }}>Songs not found on Spotify</summary>
          <ul style={{ marginTop: "0.5rem", paddingLeft: "1.25rem" }}>
            {result.failedSongs.map((title, i) => (
              <li key={i}>{title}</li>
            ))}
          </ul>
        </details>
      )}

      <a
        href={result.spotifyPlaylistUrl}
        target="_blank"
        rel="noopener noreferrer"
        style={{ ...greenButtonStyle, fontSize: "0.9rem" }}
      >
        Open in Spotify
      </a>
    </div>
  );
}

export default function DashboardPage() {
  const [profile, setProfile] = useState<SpotifyUser | null>(null);
  const [jobs, setJobs] = useState<PublicJob[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [playlistUrl, setPlaylistUrl] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null);

  const loadJobs = useCallback(async () => {
    const data = await fetchApi<{ jobs: PublicJob[] }>("/api/jobs/list");
    setJobs(data.jobs);
  }, []);

  // When the page opens, load the user's profile first, then their jobs.
  useEffect(() => {
    (async () => {
      try {
        setProfile(await fetchApi<SpotifyUser>("/api/me"));
        await loadJobs();
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : "Failed to load");
      }
    })();
  }, [loadJobs]);

  // While a job is still running, check on it every 2 seconds so the progress
  // bar moves. Once every job has finished, the checking stops.
  const hasActiveJobs = jobs.some(job => job.status === "queued" || job.status === "processing");

  useEffect(() => {
    if (!hasActiveJobs) return;

    const interval = setInterval(async () => {
      const activeIds = jobs
        .filter(job => job.status === "queued" || job.status === "processing")
        .map(job => job.jobId);

      const updates = await Promise.all(
        activeIds.map(id => fetchApi<PublicJob>(`/api/jobs/${id}`).catch(() => null))
      );

      setJobs(current =>
        current.map(job => updates.find(update => update?.jobId === job.jobId) ?? job)
      );
    }, POLL_INTERVAL_MS);

    return () => clearInterval(interval);
  }, [hasActiveJobs, jobs]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setSubmitError(null);
    setSubmitSuccess(null);

    try {
      const data = await fetchApi<{ jobId: string }>("/api/jobs/submit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ playlistUrl, visibility: "private" }),
      });
      setSubmitSuccess(`Job submitted: ${data.jobId}`);
      setPlaylistUrl("");
      await loadJobs();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Failed to submit");
    } finally {
      setSubmitting(false);
    }
  };

  if (loadError) return <div style={pageStyle}>Error: {loadError}</div>;
  if (!profile) return <div style={pageStyle}>Loading...</div>;

  const countByStatus = (...statuses: PublicJob["status"][]) =>
    jobs.filter(job => statuses.includes(job.status)).length;

  return (
    <main style={pageStyle}>
      <header
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "2rem",
          paddingBottom: "1rem",
          borderBottom: `2px solid ${colors.green}`,
        }}
      >
        <div>
          <h1 style={{ margin: 0, fontSize: "2.5rem", color: colors.green }}>SyncWave</h1>
          <p style={{ margin: "0.5rem 0 0 0", color: colors.muted }}>
            YouTube to Spotify playlist migration
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: "1rem" }}>
          {profile.images?.[0] && (
            // eslint-disable-next-line @next/next/no-img-element -- the picture comes straight from Spotify
            <img
              src={profile.images[0].url}
              width={50}
              height={50}
              alt="Spotify profile"
              style={{ borderRadius: "50%", border: `2px solid ${colors.green}` }}
            />
          )}
          <div>
            <div style={{ fontWeight: "bold", fontSize: "1.1rem" }}>{profile.display_name}</div>
            <div style={{ color: colors.muted, fontSize: "0.9rem" }}>{profile.id}</div>
          </div>
        </div>
      </header>

      <section
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fit, minmax(200px, 1fr))",
          gap: "1rem",
          marginBottom: "2rem",
        }}
      >
        <StatCard label="Total Jobs" value={jobs.length} color={colors.green} />
        <StatCard label="Completed" value={countByStatus("completed")} color={colors.green} />
        <StatCard
          label="In Progress"
          value={countByStatus("queued", "processing")}
          color={colors.orange}
        />
        <StatCard label="Failed" value={countByStatus("failed")} color={colors.red} />
      </section>

      <section style={{ marginBottom: "2rem" }}>
        <h2 style={{ fontSize: "1.5rem", marginBottom: "1rem" }}>Migrate a YouTube Playlist</h2>
        <form onSubmit={handleSubmit} style={panelStyle}>
          <label
            htmlFor="playlistUrl"
            style={{ display: "block", marginBottom: "0.5rem", color: colors.muted, fontSize: "0.9rem" }}
          >
            YouTube playlist URL
          </label>
          <input
            id="playlistUrl"
            type="url"
            value={playlistUrl}
            onChange={e => setPlaylistUrl(e.target.value)}
            placeholder="https://www.youtube.com/playlist?list=..."
            required
            disabled={submitting}
            style={{
              width: "100%",
              padding: "0.75rem",
              marginBottom: "1rem",
              backgroundColor: colors.page,
              border: `1px solid ${colors.border}`,
              borderRadius: "4px",
              color: "#fff",
              fontSize: "1rem",
            }}
          />

          {submitError && (
            <div style={{ ...messageBoxStyle(colors.red, "#2a1515"), marginBottom: "1rem" }}>
              {submitError}
            </div>
          )}
          {submitSuccess && (
            <div style={{ ...messageBoxStyle(colors.green, "#1a2a1a"), marginBottom: "1rem" }}>
              {submitSuccess}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting || !playlistUrl}
            style={{
              ...greenButtonStyle,
              fontSize: "1rem",
              padding: "0.75rem 2rem",
              backgroundColor: submitting ? "#555" : colors.green,
              cursor: submitting ? "not-allowed" : "pointer",
            }}
          >
            {submitting ? "Submitting..." : "Migrate Playlist"}
          </button>
        </form>
      </section>

      <section>
        <h2 style={{ fontSize: "1.5rem", marginBottom: "1rem" }}>Recent Jobs</h2>
        {jobs.length === 0 ? (
          <div style={{ ...panelStyle, textAlign: "center", padding: "4rem 2rem", color: colors.muted }}>
            No jobs yet. Submit your first playlist migration above.
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
            {jobs.map(job => (
              <JobCard key={job.jobId} job={job} />
            ))}
          </div>
        )}
      </section>
    </main>
  );
}
