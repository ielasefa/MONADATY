import { prisma } from "./prisma";

const DEFAULT_JOBS = [
  { name: "low-stock-alert", description: "Check low stock notifications", type: "hourly", cronExpression: "0 * * * *" },
];

export async function initializeDefaultJobs() {
  for (const job of DEFAULT_JOBS) {
    await prisma.scheduledJob.upsert({
      where: { name: job.name },
      update: { description: job.description, type: job.type, cronExpression: job.cronExpression },
      create: { name: job.name, description: job.description, type: job.type, cronExpression: job.cronExpression },
    });
  }
}

export async function getJobs() {
  return prisma.scheduledJob.findMany({
    where: { name: { in: DEFAULT_JOBS.map(job => job.name) } },
    orderBy: { name: "asc" },
  });
}

export async function getJob(id: string) {
  return prisma.scheduledJob.findUnique({ where: { id } });
}

export async function updateJob(id: string, data: {
  enabled?: boolean;
  cronExpression?: string;
  config?: string;
}) {
  await prisma.scheduledJob.update({ where: { id }, data });
}

export async function runJob(jobId: string, triggeredBy = "manual") {
  const job = await prisma.scheduledJob.findUnique({ where: { id: jobId } });
  if (!job) throw new Error("Job not found");

  const startedAt = new Date();
  let status = "success";
  let output = "";
  let error = "";

  try {
    const result = await executeJob(job.name);
    output = result;
  } catch (e: unknown) {
    status = "failed";
    error = e instanceof Error ? e.message : "Unknown error";
  }

  const finishedAt = new Date();
  const duration = Math.round((finishedAt.getTime() - startedAt.getTime()) / 1000);

  await prisma.jobLog.create({
    data: {
      jobId,
      status,
      startedAt,
      finishedAt,
      duration,
      output,
      error,
      triggeredBy,
    },
  });

  await prisma.scheduledJob.update({
    where: { id: jobId },
    data: {
      lastRunAt: finishedAt,
      lastStatus: status,
      lastDuration: duration,
      totalRuns: { increment: 1 },
      failureCount: status === "failed" ? { increment: 1 } : undefined,
    },
  });

  return { status, duration, output, error };
}

async function executeJob(jobName: string): Promise<string> {
  switch (jobName) {
    case "low-stock-alert":
      const { ensureLowStockNotifications } = await import("./admin-notifications");
      await ensureLowStockNotifications();
      return "Low stock notifications checked";
    default:
      throw new Error("This job has no configured runner.");
  }
}

export async function getJobLogs(jobId: string, limit = 50) {
  return prisma.jobLog.findMany({
    where: { jobId },
    orderBy: { createdAt: "desc" },
    take: limit,
  });
}

export async function getAllJobLogs(limit = 100) {
  return prisma.jobLog.findMany({
    where: { NOT: { output: { endsWith: "(simulated)" } } },
    orderBy: { createdAt: "desc" },
    take: limit,
  }) as unknown as (Awaited<ReturnType<typeof prisma.jobLog.findMany>>[0] & { job?: unknown })[];
}
