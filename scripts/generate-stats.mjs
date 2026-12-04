import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";

function localGhToken() {
  try {
    return execFileSync("gh", ["auth", "token"], { encoding: "utf8" }).trim();
  } catch {
    return "";
  }
}

const LOGIN = process.env.LOGIN || "Dhani1141";
const TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || localGhToken();

if (!TOKEN) {
  console.error("GH_TOKEN, GITHUB_TOKEN, or an authenticated gh CLI session is required.");
  process.exit(1);
}

const THEME = {
  bg: "#0D1117",
  border: "#30363D",
  text: "#F8FAFC",
  dim: "#94A3B8",
  cyan: "#06B6D4",
  violet: "#8B5CF6",
  indigo: "#6366F1",
  emerald: "#10B981",
  amber: "#F59E0B",
  sky: "#22D3EE",
};

async function graphql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: {
      Authorization: `bearer ${TOKEN}`,
      "Content-Type": "application/json",
      "User-Agent": "profile-stats-generator",
    },
    body: JSON.stringify({ query, variables }),
  });

  if (!res.ok) {
    throw new Error(`GraphQL HTTP ${res.status}: ${await res.text()}`);
  }
  const json = await res.json();
  if (json.errors) {
    throw new Error(`GraphQL: ${JSON.stringify(json.errors)}`);
  }
  return json.data;
}

const PROFILE_QUERY = `
query ($login: String!) {
  user(login: $login) {
    followers { totalCount }
    contributionsCollection {
      totalCommitContributions
      totalPullRequestContributions
      totalIssueContributions
      restrictedContributionsCount
      contributionCalendar { totalContributions }
    }
  }
}`;

const REPO_QUERY = `
query ($login: String!, $cursor: String) {
  user(login: $login) {
    repositories(first: 100, after: $cursor, ownerAffiliations: OWNER, isFork: false) {
      totalCount
      pageInfo { hasNextPage endCursor }
      nodes {
        name
        homepageUrl
        stargazerCount
        languages(first: 12, orderBy: { field: SIZE, direction: DESC }) {
          edges { size node { name color } }
        }
      }
    }
  }
}`;

async function collect() {
  const profile = await graphql(PROFILE_QUERY, { login: LOGIN });
  const c = profile.user.contributionsCollection;

  let cursor = null;
  let stars = 0;
  let repoCount = 0;
  let liveDeployments = 0;
  const langBytes = new Map();
  const langColor = new Map();

  do {
    const data = await graphql(REPO_QUERY, { login: LOGIN, cursor });
    const repos = data.user.repositories;
    repoCount = repos.totalCount;

    for (const repo of repos.nodes) {
      stars += repo.stargazerCount;
      if (repo.homepageUrl && repo.homepageUrl.trim().length > 0) {
        liveDeployments++;
      }
      // Exclude the profile README repository from language distribution
      if (repo.name.toLowerCase() === LOGIN.toLowerCase()) continue;

      for (const edge of repo.languages.edges) {
        const name = edge.node.name;
        langBytes.set(name, (langBytes.get(name) || 0) + edge.size);
        if (edge.node.color) langColor.set(name, edge.node.color);
      }
    }

    cursor = repos.pageInfo.hasNextPage ? repos.pageInfo.endCursor : null;
  } while (cursor);

  const totalBytes = [...langBytes.values()].reduce((a, b) => a + b, 0) || 1;
  const languages = [...langBytes.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([name, size]) => ({
      name,
      pct: (size / totalBytes) * 100,
      color: langColor.get(name) || THEME.cyan,
    }));

  return {
    contributions: c.contributionCalendar.totalContributions,
    commits: c.totalCommitContributions,
    prsAndIssues: c.totalPullRequestContributions + c.totalIssueContributions,
    repos: repoCount,
    liveDeployments,
    stars,
    languages,
  };
}

const esc = (s) =>
  String(s).replace(/[&<>"']/g, (ch) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[ch])
  );

const fmt = (n) => Number(n || 0).toLocaleString("en-US");

function statCell(x, y, value, label, color, delay) {
  return `
    <g class="rise" style="animation-delay:${delay}s">
      <text x="${x}" y="${y}" class="stat-num" fill="${color}">${fmt(value)}</text>
      <text x="${x}" y="${y + 22}" class="stat-label">${esc(label)}</text>
    </g>`;
}

function langRow(x, y, lang, i) {
  const barW = 260;
  const w = Math.max(4, (lang.pct / 100) * barW);
  return `
    <g class="rise" style="animation-delay:${0.45 + i * 0.08}s">
      <text x="${x}" y="${y}" class="lang-name">${esc(lang.name)}</text>
      <text x="${x + barW}" y="${y}" class="lang-pct" text-anchor="end">${lang.pct.toFixed(1)}%</text>
      <rect x="${x}" y="${y + 8}" width="${barW}" height="7" rx="3.5" fill="#1E293B"/>
      <rect x="${x}" y="${y + 8}" width="0" height="7" rx="3.5" fill="${esc(lang.color)}">
        <animate attributeName="width" from="0" to="${w.toFixed(2)}" dur="1.0s" fill="freeze"
                 calcMode="spline" keySplines="0.2 0.7 0.3 1" begin="${0.45 + i * 0.08}s"/>
      </rect>
    </g>`;
}

function render(d) {
  const W = 1000;
  const H = 310;

  const stats = [
    [56, 118, d.contributions, "Contributions (1y)", THEME.cyan],
    [252, 118, d.commits, "Commits (1y)", THEME.violet],
    [426, 118, d.repos, "Repositories", THEME.indigo],
    [56, 206, d.liveDeployments, "Live Web Apps", THEME.emerald],
    [252, 206, d.prsAndIssues, "PRs & Issues", THEME.amber],
    [426, 206, d.stars, "Stars Earned", THEME.sky],
  ];

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" fill="none" role="img" aria-label="GitHub statistics for ${esc(LOGIN)}">
  <title>GitHub statistics for ${esc(LOGIN)}</title>
  <defs>
    <linearGradient id="accent" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="${THEME.cyan}"/>
      <stop offset="50%" stop-color="${THEME.indigo}"/>
      <stop offset="100%" stop-color="${THEME.violet}"/>
    </linearGradient>
    <radialGradient id="glow" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="${THEME.indigo}" stop-opacity="0.20"/>
      <stop offset="100%" stop-color="${THEME.indigo}" stop-opacity="0"/>
    </radialGradient>
    <clipPath id="card"><rect width="${W}" height="${H}" rx="16"/></clipPath>
  </defs>

  <style>
    .stat-num   { font: 700 30px 'Inter', 'Segoe UI', system-ui, sans-serif; }
    .stat-label { font: 500 12px 'JetBrains Mono', ui-monospace, SFMono-Regular, Consolas, monospace; fill: ${THEME.dim}; letter-spacing: .3px; }
    .heading    { font: 700 13px 'JetBrains Mono', ui-monospace, SFMono-Regular, Consolas, monospace; fill: ${THEME.dim}; letter-spacing: 1.6px; }
    .lang-name  { font: 600 13px 'Inter', 'Segoe UI', system-ui, sans-serif; fill: ${THEME.text}; }
    .lang-pct   { font: 600 12px 'JetBrains Mono', ui-monospace, SFMono-Regular, Consolas, monospace; fill: ${THEME.dim}; }
    .foot       { font: 500 11px 'JetBrains Mono', ui-monospace, SFMono-Regular, Consolas, monospace; fill: ${THEME.dim}; }
    .rise { animation: rise .75s cubic-bezier(.2,.7,.3,1) both; }
    @keyframes rise { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
    @media (prefers-reduced-motion: reduce) { * { animation: none !important; } }
  </style>

  <g clip-path="url(#card)">
    <rect width="${W}" height="${H}" fill="${THEME.bg}"/>
    <ellipse cx="810" cy="70" rx="300" ry="200" fill="url(#glow)"/>
    <rect width="${W}" height="3" fill="url(#accent)"/>

    <text x="56" y="60" class="heading">GITHUB TELEMETRY</text>
    <text x="644" y="60" class="heading">CODEBASE LANGUAGES</text>

    ${stats.map(([x, y, v, l, c], i) => statCell(x, y, v, l, c, 0.08 + i * 0.06)).join("")}

    <line x1="604" y1="42" x2="604" y2="266" stroke="${THEME.border}" stroke-opacity="0.7"/>

    ${d.languages.map((lang, i) => langRow(644, 98 + i * 33, lang, i)).join("")}

    <text x="56" y="282" class="foot">profile repo excluded from languages · updated ${new Date().toISOString().slice(0, 10)}</text>
  </g>

  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="16" fill="none" stroke="${THEME.border}" stroke-opacity="0.8"/>
</svg>
`;
}

const data = await collect();
const svg = render(data);

await mkdir("assets", { recursive: true });
await writeFile("assets/stats.svg", svg, "utf8");

console.log(
  `stats.svg written — ${data.contributions} contributions, ${data.commits} commits, ` +
    `${data.repos} repos, ${data.liveDeployments} live apps, ${data.stars} stars, ` +
    `langs: ${data.languages.map((l) => `${l.name} ${l.pct.toFixed(1)}%`).join(", ")}`
);
