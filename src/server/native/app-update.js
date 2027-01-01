// SPDX-License-Identifier: GPL-3.0-only
// 应用更新检查：对比 GitHub Releases 最新版本与本地 package.json 版本。
// 仅提供版本信息供用户手工下载决策，不代为下载或安装。
// 解析逻辑为纯函数独立导出，便于单测；GitHub 请求封装为可注入 fetch 实现。
const GITHUB_LATEST_API = 'https://api.github.com/repos/zfdang/hongguo-open-player/releases/latest';
const RELEASE_PAGE_URL = 'https://github.com/zfdang/hongguo-open-player/releases/latest';
const FETCH_TIMEOUT_MS = 10 * 1000;

// 从 "v1.2.3" / "1.2.3-rc.1" 等字符串中提取三段数字版本，无法解析返回 null
function normalizeVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(value || '').trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

// 语义化版本三段比较：a > b 返回 1，a < b 返回 -1，相等或无法比较返回 0
function compareVersions(a, b) {
  const sa = normalizeVersion(a);
  const sb = normalizeVersion(b);
  if (!sa || !sb) return 0;
  for (let i = 0; i < 3; i++) {
    if (sa[i] !== sb[i]) return sa[i] > sb[i] ? 1 : -1;
  }
  return 0;
}

// 把 GitHub releases/latest 响应裁剪为前端所需的版本信息
function parseLatestRelease(payload, currentVersion) {
  const tag = typeof payload?.tag_name === 'string' ? payload.tag_name.trim() : '';
  if (!normalizeVersion(tag)) throw new Error('Release 响应缺少有效版本号');
  return {
    latest: tag.replace(/^v/i, ''),
    tag,
    hasUpdate: compareVersions(tag, currentVersion) > 0,
    releaseUrl: typeof payload?.html_url === 'string' && payload.html_url ? payload.html_url : RELEASE_PAGE_URL,
    publishedAt: typeof payload?.published_at === 'string' ? payload.published_at : null,
  };
}

// 从 GitHub releases/latest 重定向地址中解析最新 tag（不消耗 REST API 匿名限额）
function parseReleaseTagFromUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl, RELEASE_PAGE_URL);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') return null;
    const match = /^\/zfdang\/hongguo-open-player\/releases\/tag\/([^/?#]+)$/i.exec(parsed.pathname);
    if (!match) return null;
    const tag = decodeURIComponent(match[1]).trim();
    if (!normalizeVersion(tag)) return null;
    return {
      tag_name: tag,
      html_url: parsed.href,
      published_at: null,
    };
  } catch {
    return null;
  }
}

// 读取失败响应体用于判定限流原因（截取前 1KB）；读取失败时释放 body 避免连接悬挂
async function readErrorBody(response, maxLength = 1024) {
  try {
    if (typeof response?.text === 'function') {
      return String(await response.text()).slice(0, maxLength);
    }
  } catch {
    // 读取响应体失败不影响后续判定
  }
  try {
    await response?.body?.cancel?.();
  } catch {
    // 忽略释放失败
  }
  return '';
}

// 判定响应是否触发 GitHub API 限流（429 或带限流特征的 403）。
// GitHub 主限流响应带 x-ratelimit-remaining: 0，次级限流可能只体现在响应体 message 中。
function isRateLimitedResponse(response, bodyText = '') {
  if (response?.status === 429) return true;
  if (response?.status !== 403) return false;
  return (
    response.headers?.get?.('x-ratelimit-remaining') === '0'
    || Boolean(response.headers?.get?.('retry-after'))
    || /rate limit/i.test(String(response.statusText || ''))
    || /rate limit/i.test(bodyText)
  );
}

// 通过 releases/latest 的 HEAD 重定向获取最新版本号，避免共享出口 IP 触发 API 匿名限流
async function fetchLatestReleaseFromRedirect(fetchImpl = fetch) {
  const response = await fetchImpl(RELEASE_PAGE_URL, {
    method: 'HEAD',
    redirect: 'manual',
    headers: {
      'User-Agent': 'hongguo-player-update-check',
    },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  response.body?.cancel?.().catch(() => {});
  const status = response?.status;
  // 仅信任重定向响应的 Location；部分运行时会忽略 manual 自动跟随，此时从最终 URL 解析
  const location = status >= 300 && status < 400 ? response.headers?.get?.('location') : '';
  const target = location || response.url || '';
  const parsed = parseReleaseTagFromUrl(target);
  if (parsed) return parsed;
  throw Object.assign(new Error(`GitHub Releases 重定向解析失败（HTTP ${status ?? 'unknown'}）`), { code: 'UPDATE_CHECK_FAILED' });
}

// 请求 GitHub Releases 最新发布信息（GitHub API 要求携带 User-Agent）
// 优先请求 REST API 获取完整发布信息；若触发限流或请求失败，则回退到 releases/latest 重定向解析。
async function fetchLatestRelease(fetchImpl = fetch) {
  if (typeof fetchImpl !== 'function') throw Object.assign(new Error('当前运行环境不支持 fetch'), { code: 'UPDATE_CHECK_FAILED' });
  let apiError;
  try {
    const response = await fetchImpl(GITHUB_LATEST_API, {
      headers: {
        'User-Agent': 'hongguo-player-update-check',
        Accept: 'application/vnd.github+json',
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (response.ok) return await response.json();
    const bodyText = await readErrorBody(response);
    const rateLimited = isRateLimitedResponse(response, bodyText);
    apiError = Object.assign(new Error(`GitHub Releases 请求失败（HTTP ${response.status}）`), {
      code: rateLimited ? 'UPDATE_RATE_LIMITED' : 'UPDATE_CHECK_FAILED',
      status: response.status,
      rateLimited,
    });
  } catch (err) {
    const hasOwnCode = err?.code === 'UPDATE_RATE_LIMITED' || err?.code === 'UPDATE_CHECK_FAILED';
    apiError = hasOwnCode ? err : Object.assign(new Error(err?.message || 'GitHub Releases 请求失败'), {
      code: 'UPDATE_CHECK_FAILED',
      cause: err,
    });
  }
  try {
    return await fetchLatestReleaseFromRedirect(fetchImpl);
  } catch {
    throw apiError;
  }
}

module.exports = {
  GITHUB_LATEST_API,
  RELEASE_PAGE_URL,
  normalizeVersion,
  compareVersions,
  parseLatestRelease,
  parseReleaseTagFromUrl,
  fetchLatestReleaseFromRedirect,
  fetchLatestRelease,
};
