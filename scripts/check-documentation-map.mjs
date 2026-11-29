import { access, readFile, readdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateStableReleaseVersion } from "./release-tools.mjs";

const catalogRelativePath = "docs/README.md";
const releaseNotesRelativePath = "docs/release-notes.md";
const ignoredDirectories = new Set([
  ".git",
  ".vs",
  "artifacts",
  "bin",
  "coverage",
  "dist",
  "node_modules",
  "obj",
  "TestResults",
]);
const generatedSiteDirectories = new Set(["apps/public-site/app", "apps/public-site/dev-app"]);
const ignoredRootDirectories = new Set([".codex-temp", ".site-dev"]);

export async function checkDocumentationMap({ root = process.cwd(), publicSurfaces } = {}) {
  const markdownFiles = await collectMarkdownFiles(root, root);
  const resolvedPublicSurfaces = publicSurfaces ?? (await collectPublicDocumentationSurfaces(root));
  const publicIntakeSurfaces = await collectPublicIntakeSurfaces(root);
  const documentationFiles = [
    ...new Set([...markdownFiles, ...resolvedPublicSurfaces, ...publicIntakeSurfaces]),
  ].sort();
  const requiredFiles = [
    ...new Set(
      markdownFiles
        .filter((file) => file !== catalogRelativePath)
        .concat(resolvedPublicSurfaces, publicIntakeSurfaces),
    ),
  ].sort();
  const errors = [];

  if (!markdownFiles.includes(catalogRelativePath)) {
    return {
      checkedLinks: 0,
      errors: [`Missing canonical documentation map: ${catalogRelativePath}`],
      requiredFiles,
    };
  }

  for (const publicSurface of resolvedPublicSurfaces) {
    if (!(await exists(path.join(root, publicSurface)))) {
      errors.push(`Missing required public documentation surface: ${publicSurface}`);
    }
  }

  const catalogContents = await readFile(path.join(root, catalogRelativePath), "utf8");
  const catalogTargets = new Map();
  for (const target of extractLocalLinkTargets(catalogContents)) {
    const resolved = resolveTarget(root, catalogRelativePath, target);
    if (!resolved) {
      continue;
    }

    catalogTargets.set(resolved, (catalogTargets.get(resolved) ?? 0) + 1);
  }

  for (const requiredFile of requiredFiles) {
    const count = catalogTargets.get(requiredFile) ?? 0;
    if (count === 0) {
      errors.push(`Documentation map does not catalog: ${requiredFile}`);
    } else if (count > 1) {
      errors.push(
        `Documentation map catalogs '${requiredFile}' ${count} times; keep one authoritative row.`,
      );
    }
  }

  let checkedLinks = 0;
  const npmScriptReferences = [];
  const markdownFileSet = new Set(markdownFiles);
  for (const sourceFile of documentationFiles) {
    const contents = await readFile(path.join(root, sourceFile), "utf8");
    if (sourceFile === releaseNotesRelativePath) {
      const newestVersionHeading = /^##[ \t]+v(?<version>[^\r\n]*)$/mu.exec(contents);
      if (newestVersionHeading) {
        try {
          validateStableReleaseVersion(newestVersionHeading.groups.version.trim());
        } catch (error) {
          errors.push(`${releaseNotesRelativePath}: ${error.message}`);
        }
      }
    }
    if (markdownFileSet.has(sourceFile)) {
      for (const target of extractLocalLinkTargets(contents)) {
        const resolved = resolveTarget(root, sourceFile, target);
        if (!resolved) {
          continue;
        }

        checkedLinks += 1;
        if (!(await exists(path.join(root, resolved)))) {
          errors.push(`${sourceFile} links to missing local target: ${target}`);
        }
      }
    }

    for (const scriptName of extractNpmScriptReferences(contents)) {
      npmScriptReferences.push({ sourceFile, scriptName });
    }
  }

  if (npmScriptReferences.length > 0) {
    const availableScripts = await collectNpmScriptNames(root);
    for (const { sourceFile, scriptName } of npmScriptReferences) {
      if (!availableScripts.has(scriptName)) {
        errors.push(`${sourceFile} references missing npm script: ${scriptName}`);
      }
    }
  }

  return { checkedLinks, errors, requiredFiles };
}

async function collectPublicDocumentationSurfaces(root) {
  const siteRoot = path.join(root, "apps", "public-site");
  if (!(await exists(siteRoot))) {
    return [];
  }

  return (await collectFiles(siteRoot, root, (relative) => generatedSiteDirectories.has(relative)))
    .filter((file) => {
      if (file === "apps/public-site/config.php") {
        return false;
      }
      const extension = path.extname(file).toLowerCase();
      return (
        extension === ".html" ||
        extension === ".php" ||
        path.basename(file).toLowerCase() === "llms.txt"
      );
    })
    .sort();
}

async function collectPublicIntakeSurfaces(root) {
  const issueTemplateRoot = path.join(root, ".github", "ISSUE_TEMPLATE");
  if (!(await exists(issueTemplateRoot))) {
    return [];
  }

  return (await collectFiles(issueTemplateRoot, root))
    .filter((file) => {
      const extension = path.extname(file).toLowerCase();
      return extension === ".yml" || extension === ".yaml";
    })
    .sort();
}

async function collectFiles(directory, root, skipDirectory = () => false) {
  const files = [];
  const entries = await readdir(directory, { withFileTypes: true });

  for (const entry of entries) {
    const absolutePath = path.join(directory, entry.name);
    const relativePath = toRepoPath(path.relative(root, absolutePath));
    if (entry.isDirectory()) {
      if (!skipDirectory(relativePath, entry.name)) {
        files.push(...(await collectFiles(absolutePath, root, skipDirectory)));
      }
    } else if (entry.isFile()) {
      files.push(relativePath);
    }
  }

  return files;
}

async function collectMarkdownFiles(directory, root) {
  return (
    await collectFiles(
      directory,
      root,
      (relative, name) =>
        ignoredDirectories.has(name) ||
        ignoredRootDirectories.has(relative) ||
        generatedSiteDirectories.has(relative),
    )
  )
    .filter((file) => file.toLowerCase().endsWith(".md"))
    .sort();
}

function extractLocalLinkTargets(contents) {
  const targets = [];
  const inlineLinkPattern = /(?<!!)\[[^\]\r\n]*\]\((?<target><[^>\r\n]+>|[^)\r\n]+)\)/gu;
  const referenceLinkPattern = /^\s*\[[^\]\r\n]+\]:\s*(?<target><[^>\r\n]+>|\S+)/gmu;

  for (const pattern of [inlineLinkPattern, referenceLinkPattern]) {
    for (const match of contents.matchAll(pattern)) {
      const target = normalizeRawTarget(match.groups?.target ?? "");
      if (target && !isExternalOrAnchor(target)) {
        targets.push(target);
      }
    }
  }

  return targets;
}

function extractNpmScriptReferences(contents) {
  return [...contents.matchAll(/\bnpm\s+run\s+(?<script>[a-z0-9][a-z0-9:_-]*)/giu)]
    .map((match) => match.groups?.script)
    .filter(Boolean);
}

async function collectNpmScriptNames(root) {
  const names = new Set();
  const rootPackageJson = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
  const workspaces = Array.isArray(rootPackageJson.workspaces)
    ? rootPackageJson.workspaces
    : (rootPackageJson.workspaces?.packages ?? []);
  const packageFiles = [
    "package.json",
    ...workspaces.map((workspace) => path.join(workspace, "package.json")),
  ];

  for (const packageFile of packageFiles) {
    const packageJson = JSON.parse(await readFile(path.join(root, packageFile), "utf8"));
    for (const name of Object.keys(packageJson.scripts ?? {})) {
      names.add(name);
    }
  }
  return names;
}

function normalizeRawTarget(rawTarget) {
  const trimmed = rawTarget.trim();
  if (trimmed.startsWith("<") && trimmed.endsWith(">")) {
    return trimmed.slice(1, -1);
  }

  return trimmed.split(/\s+(?=["'])/u, 1)[0] ?? "";
}

function isExternalOrAnchor(target) {
  return target.startsWith("#") || /^[a-z][a-z0-9+.-]*:/iu.test(target) || target.startsWith("//");
}

function resolveTarget(root, sourceFile, target) {
  const pathOnly = target.split(/[?#]/u, 1)[0];
  if (!pathOnly) {
    return null;
  }

  let decoded;
  try {
    decoded = decodeURIComponent(pathOnly);
  } catch {
    return null;
  }

  const absoluteTarget = decoded.startsWith("/")
    ? path.resolve(root, decoded.slice(1))
    : path.resolve(root, path.dirname(sourceFile), decoded);
  const relativeTarget = path.relative(root, absoluteTarget);
  if (
    relativeTarget === ".." ||
    relativeTarget.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeTarget)
  ) {
    return null;
  }

  return toRepoPath(relativeTarget);
}

async function exists(filePath) {
  try {
    await access(filePath);
    return true;
  } catch {
    return false;
  }
}

function toRepoPath(filePath) {
  return filePath.split(path.sep).join("/");
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  const result = await checkDocumentationMap();
  if (result.errors.length > 0) {
    for (const error of result.errors) {
      console.error(`docs:check: ${error}`);
    }
    process.exitCode = 1;
  } else {
    console.log(
      `Documentation map covers ${result.requiredFiles.length} maintained files and ${result.checkedLinks} local links.`,
    );
  }
}
