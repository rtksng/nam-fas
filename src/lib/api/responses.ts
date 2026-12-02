import "server-only";

import { IDEMPOTENCY } from "@/config/constants";
import type { AppError } from "@/lib/errors";
import type { IdempotentResult } from "@/lib/idempotency";

import type { PageMeta } from "./pagination";

/** `{ data }` with status 200 (or the given status). */
export function ok<T>(data: T, init: ResponseInit = {}): Response {
  return Response.json({ data }, { status: 200, ...init });
}

export function created<T>(data: T, init: ResponseInit = {}): Response {
  return Response.json({ data }, { status: 201, ...init });
}

export function paginated<T>(data: T[], meta: PageMeta): Response {
  return Response.json({ data, meta }, { status: 200 });
}

export function noContent(): Response {
  return new Response(null, { status: 204 });
}

/** Response for an idempotent operation (marks replays with `Idempotent-Replayed: true`). */
export function idempotentResponse<T>(result: IdempotentResult<T>): Response {
  return Response.json(
    { data: result.data },
    {
      status: result.status,
      headers: result.replayed ? { [IDEMPOTENCY.replayHeaderName]: "true" } : undefined,
    },
  );
}

export function errorResponse(error: AppError, requestId: string): Response {
  const body = {
    error: {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
      requestId,
    },
  };
  return Response.json(body, { status: error.status, headers: { ...error.headers, "x-request-id": requestId } });
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * A file a browser tab asked for (a PDF link) that could not be produced: a short page in plain words
 * instead of the JSON error, with the same status. It holds only the message and the request id; the
 * API's strict CSP still applies (inline styles only, no scripts).
 */
export function documentErrorResponse(error: AppError, requestId: string, what: string): Response {
  const title = escapeHtml(`${what} could not be opened`);
  const hint =
    error.status === 401
      ? "Sign in again, then open it from the page you came from."
      : "Close this tab and try again from the page you came from.";
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${title}</title>
<style>
body{margin:0;padding:48px 20px;background:#faf7f5;color:#2a1a1f;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:520px;margin:0 auto;background:#fff;border:1px solid #eadfe0;border-radius:16px;padding:28px}
h1{margin:0 0 12px;font-size:20px}
p{margin:0 0 12px;line-height:1.5}
.ref{color:#6b5b60;font-size:13px}
</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p>${escapeHtml(error.message)}</p>
<p>${hint}</p>
<p class="ref">Reference: ${escapeHtml(requestId)}</p>
</main>
</body>
</html>`;
  return new Response(html, {
    status: error.status,
    headers: {
      ...error.headers,
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-request-id": requestId,
    },
  });
}

/** Binary file response (PDFs). */
export function fileResponse(
  body: Uint8Array | ArrayBuffer,
  options: { contentType: string; filename: string; download?: boolean; cacheControl?: string },
): Response {
  const disposition = `${options.download ? "attachment" : "inline"}; filename="${options.filename.replace(/[^A-Za-z0-9._-]/g, "_")}"`;
  const bytes = body instanceof Uint8Array ? body : new Uint8Array(body);
  return new Response(bytes as BodyInit, {
    status: 200,
    headers: {
      "content-type": options.contentType,
      "content-disposition": disposition,
      "content-length": String(bytes.byteLength),
      "cache-control": options.cacheControl ?? "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
