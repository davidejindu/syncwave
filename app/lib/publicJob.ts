import type { Job } from "@/lambda/index.d.mts";

// The parts of a job that are safe to send to the browser. The saved job
// also has the user's Spotify refresh token, and that should never leave
// the server.
export function toPublicJob(job: Job) {
  return {
    jobId: job.jobId,
    status: job.status,
    progress: job.progress,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    error: job.error,
    result: job.result,
  };
}

export type PublicJob = ReturnType<typeof toPublicJob>;
