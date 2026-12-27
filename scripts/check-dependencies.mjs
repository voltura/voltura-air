import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = fileURLToPath(new URL("..", import.meta.url));

function run(command, args, options = {}) {
  const resolvedCommand = command === "npm" ? process.execPath : command;
  const resolvedArguments =
    command === "npm"
      ? [
          process.env.npm_execpath ??
            join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"),
          ...args,
        ]
      : args;
  const result = spawnSync(resolvedCommand, resolvedArguments, {
    cwd: repositoryRoot,
    encoding: "utf8",
    ...options,
  });
  if (result.error) throw result.error;
  return result;
}

// Runtime dependencies are the security boundary. Development-tool updates are
// handled by deps:update and should not require policy exceptions in this check.
const audit = run("npm", ["audit", "--omit=dev", "--audit-level=moderate", "--json"]);
const auditReport = JSON.parse(audit.stdout || "{}");
if (audit.status !== 0 || (auditReport.metadata?.vulnerabilities?.total ?? 0) !== 0) {
  console.error(audit.stdout || audit.stderr);
  process.exit(1);
}

for (const mode of ["--vulnerable", "--deprecated"]) {
  const result = run("dotnet", [
    "list",
    "VolturaAir.slnx",
    "package",
    mode,
    "--include-transitive",
    "--format",
    "json",
  ]);
  if (result.status !== 0) {
    process.stderr.write(result.stderr);
    process.exit(result.status || 1);
  }
  const report = JSON.parse(result.stdout || "{}");
  const packages = (report.projects ?? []).flatMap((project) =>
    (project.frameworks ?? []).flatMap((framework) => [
      ...(framework.topLevelPackages ?? []),
      ...(framework.transitivePackages ?? []),
    ]),
  );
  if (packages.length > 0) {
    console.error(
      `Unexpected NuGet ${mode.slice(2)} findings: ${packages.map((entry) => entry.id).join(", ")}`,
    );
    process.exit(1);
  }
}

const source = readFileSync(
  new URL("../apps/windows-host/ThirdPartyNotices/libdatachannel/SOURCE.txt", import.meta.url),
  "utf8",
);
if (!source.includes("OpenSSL 3.5.10") || !source.includes("libdatachannel version: 0.25.0")) {
  console.error(
    "Native dependency provenance must identify libdatachannel 0.25.0 and OpenSSL 3.5.10.",
  );
  process.exit(1);
}

const composition = readFileSync(
  new URL("../services/relay/self-host/compose.yml", import.meta.url),
  "utf8",
);
const requiredImages = [
  "coturn/coturn:4.19.2-r0@sha256:ccdbc51e6f072130b0fc9eebda21f8d026d0a25581746c52557e887818011a3f",
  "nginx:1.30.9-alpine@sha256:83cc137be6094da4a311e2882a048eb15d463ff06250f4c05dd611d27468bdce",
  "lscr.io/linuxserver/duckdns:5347c8b7-ls103@sha256:9d0559727f19721dbb851ff69a7566bf9f61202ba961d2dc5a52833730bef786",
];
if (
  requiredImages.some((image) => !composition.includes(image)) ||
  composition.includes(":latest") ||
  /--(?:allow|no)-loopback-peers\b/u.test(composition)
) {
  console.error(
    "Check the self-hosted image digests and leave coturn loopback access disabled by default.",
  );
  process.exit(1);
}

console.log(
  "Dependency check passed: runtime npm and NuGet graphs have no known vulnerable or deprecated packages.",
);
