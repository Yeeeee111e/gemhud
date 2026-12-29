import type { CompactReport } from "./types.js";

export const MAX_COMPACT_REPORT_BYTES = 3072; // Hard 3 KiB cap

function truncateUtf8(str: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (Buffer.byteLength(str, "utf8") <= maxBytes) return str;
  const ellipsis = "...";
  const target = Math.max(0, maxBytes - Buffer.byteLength(ellipsis, "utf8"));
  let out = "";
  let used = 0;
  for (const ch of str) {
    const b = Buffer.byteLength(ch, "utf8");
    if (used + b > target) break;
    out += ch;
    used += b;
  }
  return out + ellipsis;
}

/**
 * Guarantees the returned CompactReport serializes to <= 3072 UTF-8 bytes
 * so waking up the primary IDE costs negligible context quota.
 */
export function fitCompactReport(input: CompactReport): {
  report: CompactReport;
  json: string;
  bytes: number;
  truncated: boolean;
} {
  const report: CompactReport = {
    ...input,
    filesChanged: input.filesChanged.map((f) => ({ ...f })),
    verify: input.verify ? { ...input.verify } : undefined,
    warnings: input.warnings ? [...input.warnings] : undefined,
  };

  let truncated = false;
  let json = JSON.stringify(report);
  let bytes = Buffer.byteLength(json, "utf8");
  if (bytes <= MAX_COMPACT_REPORT_BYTES) {
    return { report, json, bytes, truncated };
  }

  truncated = true;

  // Step 1: Trim verify outputTail
  if (report.verify && report.verify.outputTail) {
    report.verify.outputTail = truncateUtf8(report.verify.outputTail, 400);
    json = JSON.stringify(report);
    bytes = Buffer.byteLength(json, "utf8");
    if (bytes <= MAX_COMPACT_REPORT_BYTES) return { report, json, bytes, truncated };
  }

  // Step 2: Trim summary
  if (report.summary.length > 240) {
    report.summary = truncateUtf8(report.summary, 400);
    json = JSON.stringify(report);
    bytes = Buffer.byteLength(json, "utf8");
    if (bytes <= MAX_COMPACT_REPORT_BYTES) return { report, json, bytes, truncated };
  }

  // Step 3: Trim warnings
  if (report.warnings && report.warnings.length > 3) {
    const kept = report.warnings.slice(0, 3).map((w) => truncateUtf8(w, 120));
    kept.push(`+${report.warnings.length - 3} more warnings`);
    report.warnings = kept;
    json = JSON.stringify(report);
    bytes = Buffer.byteLength(json, "utf8");
    if (bytes <= MAX_COMPACT_REPORT_BYTES) return { report, json, bytes, truncated };
  }

  // Step 4: Drop verify outputTail if still too big
  if (report.verify) {
    report.verify.outputTail = "";
    json = JSON.stringify(report);
    bytes = Buffer.byteLength(json, "utf8");
    if (bytes <= MAX_COMPACT_REPORT_BYTES) return { report, json, bytes, truncated };
  }

  // Step 5: Cap filesChanged list to fit
  if (report.filesChanged.length > 10) {
    report.filesChanged = report.filesChanged.slice(0, 10);
    report.warnings = [
      ...(report.warnings ?? []).slice(0, 2),
      `filesChanged truncated (original count ${input.filesChanged.length})`,
    ];
    json = JSON.stringify(report);
    bytes = Buffer.byteLength(json, "utf8");
    if (bytes <= MAX_COMPACT_REPORT_BYTES) return { report, json, bytes, truncated };
  }

  // Step 6: Hard trim summary/warnings until strictly <= 3072
  report.warnings = undefined;
  report.summary = truncateUtf8(report.summary, 200);
  while (
    Buffer.byteLength(JSON.stringify(report), "utf8") > MAX_COMPACT_REPORT_BYTES &&
    report.filesChanged.length > 0
  ) {
    report.filesChanged.pop();
  }
  while (
    Buffer.byteLength(JSON.stringify(report), "utf8") > MAX_COMPACT_REPORT_BYTES &&
    report.summary.length > 0
  ) {
    report.summary = truncateUtf8(report.summary, Math.max(0, Buffer.byteLength(report.summary, "utf8") - 40));
  }

  json = JSON.stringify(report);
  bytes = Buffer.byteLength(json, "utf8");
  return { report, json, bytes, truncated };
}
