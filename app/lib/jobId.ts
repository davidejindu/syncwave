// Makes job IDs like job_mxibvoi2_byvnb08. The first part is the current
// time, so newer jobs have later IDs. The random part makes sure two jobs
// created at the same moment still get different IDs.
export function generateJobId(): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 9);
  return `job_${timestamp}_${random}`;
}
