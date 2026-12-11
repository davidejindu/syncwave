import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import type { JobMessage } from "@/lambda/index.d.mts";

const client = new SQSClient({
  region: process.env.AWS_REGION!,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID!,
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY!,
  },
});

// Puts a job on the queue. AWS sees the new message and starts the worker with it.
export async function enqueueJob(message: JobMessage): Promise<void> {
  await client.send(
    new SendMessageCommand({
      QueueUrl: process.env.AWS_SQS_QUEUE_URL!,
      MessageBody: JSON.stringify(message),
    })
  );
}
