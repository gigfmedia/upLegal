import { execFileSync } from "node:child_process";

const resendToken = /(?<![A-Za-z0-9_])re_[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/;

const ignoredFiles = new Set([
  "bun.lockb",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
]);
const ignoredSuffixes = [".min.js", ".map"];

const files = execFileSync(
  "git",
  ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR", "--"],
  {
    encoding: "utf8",
    maxBuffer: 10 * 1024 * 1024,
  },
)
  .split("\0")
  .filter(Boolean)
  .filter(
    (file) =>
      !ignoredFiles.has(file) &&
      !ignoredSuffixes.some((suffix) => file.endsWith(suffix)),
  );

const findings = [];
const readErrors = [];

for (const file of files) {
  let content;

  try {
    content = execFileSync("git", ["show", `:${file}`], {
      encoding: "buffer",
      maxBuffer: 50 * 1024 * 1024,
    });
  } catch {
    readErrors.push(file);
    continue;
  }

  if (content.indexOf(0) !== -1) {
    continue;
  }

  const lines = content.toString("utf8").split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    if (resendToken.test(lines[index])) {
      findings.push(`${file}:${index + 1}`);
    }
  }
}

if (readErrors.length > 0) {
  console.error("Unable to read staged files (values unavailable):");
  for (const file of readErrors) {
    console.error(`  ${file}`);
  }
}

if (findings.length > 0) {
  console.error(
    "Potential Resend credentials found in staged files (values redacted):",
  );
  for (const finding of findings) {
    console.error(`  ${finding}`);
  }
}

if (readErrors.length > 0 || findings.length > 0) {
  process.exit(1);
}

console.log(`No Resend credential patterns found in ${files.length} staged files.`);
