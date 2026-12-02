import http from "node:http";
import type { AddressInfo } from "node:net";

export interface ReceivedRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}

export interface FakeAnswer {
  status: number;
  body?: string;
}

/**
 * A stand-in for an S3-compatible bucket (and a health check service) on 127.0.0.1: it records every
 * request, reads each body to the end, and answers with `respond` (200 by default).
 */
export async function startFakeS3(respond?: (request: ReceivedRequest, index: number) => FakeAnswer | undefined) {
  const requests: ReceivedRequest[] = [];
  let answer = respond;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const request = {
        method: req.method ?? "",
        path: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks),
      };
      requests.push(request);
      const reply = answer?.(request, requests.length - 1) ?? { status: 200 };
      res.writeHead(reply.status, { "content-type": "application/xml" });
      res.end(reply.body ?? "");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    endpoint: `http://127.0.0.1:${port}`,
    requests,
    /** Changes how later requests are answered. */
    answerWith(next: typeof respond) {
      answer = next;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** An S3 error body. */
export function s3Error(code: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>test</Message></Error>`;
}
