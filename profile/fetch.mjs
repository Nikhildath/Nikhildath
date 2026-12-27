// Fetch public GitHub profile data with the GraphQL API.
// Usage: GITHUB_TOKEN=... node profile/fetch.mjs
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const config = JSON.parse(await fs.readFile(path.join(here, 'config.json'), 'utf8'));
const token = process.env.GITHUB_TOKEN;

if (!token) {
  console.log('GITHUB_TOKEN is not set. Skipping fetch. render.mjs will use existing data or sample data.');
  process.exit(0);
}

const query = `
  query Profile($login: String!) {
    user(login: $login) {
      login
      name
      url
      followers { totalCount }
      following { totalCount }
      repositories(
        first: 100
        privacy: PUBLIC
        ownerAffiliations: OWNER
        isFork: false
        orderBy: { field: UPDATED_AT, direction: DESC }
      ) {
        totalCount
        nodes {
          name
          url
          description
          stargazerCount
          forkCount
          primaryLanguage { name }
          languages(first: 25) {
            edges { size node { name } }
          }
        }
      }
      contributionsCollection {
        totalCommitContributions
        totalPullRequestContributions
        totalIssueContributions
        contributionCalendar {
          totalContributions
          weeks {
            contributionDays {
              contributionCount
              date
              weekday
            }
          }
        }
      }
    }
  }
`;

let payload;
try {
  const response = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'nikhil-profile-readme',
    },
    body: JSON.stringify({ query, variables: { login: config.username } }),
  });
  payload = await response.json();
  if (!response.ok || payload.errors?.length) {
    const detail = payload.errors?.map((error) => error.message).join('; ') || `HTTP ${response.status}`;
    throw new Error(detail);
  }
} catch (error) {
  console.error(`GitHub fetch failed: ${error.message}`);
  process.exit(1);
}

const user = payload.data?.user;
if (!user) {
  console.error(`GitHub user "${config.username}" was not found.`);
  process.exit(1);
}

const repos = user.repositories.nodes ?? [];
const languageBytes = new Map();
let stars = 0;

for (const repo of repos) {
  stars += repo.stargazerCount ?? 0;
  for (const edge of repo.languages?.edges ?? []) {
    const name = edge.node?.name;
    if (!name) continue;
    languageBytes.set(name, (languageBytes.get(name) ?? 0) + (edge.size ?? 0));
  }
}

const totalBytes = [...languageBytes.values()].reduce((sum, value) => sum + value, 0);
const languages = [...languageBytes.entries()]
  .map(([name, size]) => ({ name, size }))
  .sort((a, b) => b.size - a.size)
  .slice(0, 12);

const calendar = user.contributionsCollection.contributionCalendar;
const weeks = calendar.weeks.map((week) => ({
  days: week.contributionDays.map((day) => ({
    date: day.date,
    count: day.contributionCount,
    weekday: day.weekday,
  })),
}));
const firstDay = weeks[0]?.days[0]?.date ?? '';
const lastDay = weeks.at(-1)?.days.at(-1)?.date ?? '';

const data = {
  fetchedAt: new Date().toISOString(),
  login: user.login,
  sample: false,
  profile: {
    name: user.name ?? '',
    url: user.url ?? `https://github.com/${config.username}`,
    followers: user.followers.totalCount,
    following: user.following.totalCount,
  },
  stats: {
    commits: user.contributionsCollection.totalCommitContributions,
    pullRequests: user.contributionsCollection.totalPullRequestContributions,
    issues: user.contributionsCollection.totalIssueContributions,
    stars,
    repos: user.repositories.totalCount,
    followers: user.followers.totalCount,
  },
  languages: {
    totalBytes,
    items: languages
  },
  calendar: {
    total: calendar.totalContributions,
    rangeLabel: 'last 12 months',
    start: firstDay,
    end: lastDay,
    weeks,
  },
  repos: repos.map((repo) => ({
    name: repo.name,
    url: repo.url,
    stars: repo.stargazerCount,
    language: repo.primaryLanguage?.name ?? null,
  })),
};

const outDir = path.join(here, 'data');
await fs.mkdir(outDir, { recursive: true });
const outFile = path.join(outDir, 'github.json');
await fs.writeFile(outFile, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
console.log(`Saved GitHub data to ${path.relative(process.cwd(), outFile)}.`);
