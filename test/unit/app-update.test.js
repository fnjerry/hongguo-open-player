const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  GITHUB_LATEST_API,
  RELEASE_PAGE_URL,
  normalizeVersion,
  compareVersions,
  parseLatestRelease,
  parseReleaseTagFromUrl,
  fetchLatestReleaseFromRedirect,
  fetchLatestRelease,
} = require('../../src/server/native/app-update');

test('GITHUB_LATEST_API 指向当前项目仓库', () => {
  assert.equal(GITHUB_LATEST_API, 'https://api.github.com/repos/zfdang/hongguo-open-player/releases/latest');
});

test('normalizeVersion 提取三段数字并容忍 v 前缀与预发布段', () => {
  assert.deepEqual(normalizeVersion('v1.2.3'), [1, 2, 3]);
  assert.deepEqual(normalizeVersion('1.2.3-rc.1'), [1, 2, 3]);
  assert.deepEqual(normalizeVersion(' v10.0.2 '), [10, 0, 2]);
  assert.equal(normalizeVersion('abc'), null);
  assert.equal(normalizeVersion(''), null);
  assert.equal(normalizeVersion(null), null);
});

test('compareVersions 按三段语义比较', () => {
  assert.equal(compareVersions('1.0.2', '1.0.1'), 1);
  assert.equal(compareVersions('v1.1.0', '1.0.9'), 1);
  assert.equal(compareVersions('1.0.1', '1.0.1'), 0);
  assert.equal(compareVersions('0.9.9', '1.0.0'), -1);
  assert.equal(compareVersions('bad', '1.0.0'), 0);
});

const releasePayload = {
  tag_name: 'v1.13.0',
  body: '## 更新内容\n- 修复切集卡顿',
  html_url: 'https://github.com/zfdang/hongguo-open-player/releases/tag/v1.13.0',
  published_at: '2026-12-01T00:00:00Z',
  assets: [],
};

test('parseLatestRelease 输出版本信息并判定 hasUpdate', () => {
  const info = parseLatestRelease(releasePayload, '1.12.3');
  assert.equal(info.latest, '1.13.0');
  assert.equal(info.tag, 'v1.13.0');
  assert.equal(info.hasUpdate, true);
  assert.equal(info.releaseUrl, releasePayload.html_url);
  assert.equal(info.publishedAt, releasePayload.published_at);
});

test('parseLatestRelease 同版本与降级均判定无更新', () => {
  assert.equal(parseLatestRelease(releasePayload, '1.13.0').hasUpdate, false);
  assert.equal(parseLatestRelease(releasePayload, '1.14.0').hasUpdate, false);
});

test('parseLatestRelease 缺少有效 tag 时抛错', () => {
  assert.throws(() => parseLatestRelease({ tag_name: 'not-a-version' }, '1.0.1'), /有效版本号/);
});

test('parseLatestRelease 缺少 html_url 时回退到 releases/latest', () => {
  const info = parseLatestRelease({ tag_name: 'v1.13.0' }, '1.0.0');
  assert.equal(info.releaseUrl, 'https://github.com/zfdang/hongguo-open-player/releases/latest');
});

test('fetchLatestRelease 非 200 响应抛出 UPDATE_CHECK_FAILED', async () => {
  await assert.rejects(
    fetchLatestRelease(async () => ({ ok: false, status: 403 })),
    /HTTP 403/,
  );
});

test('fetchLatestRelease 注入的 fetch 缺失时报错', async () => {
  // null 不触发默认参数（undefined 才会回退到全局 fetch），用于验证无 fetch 环境的报错
  await assert.rejects(fetchLatestRelease(null), /fetch/);
});

test('parseReleaseTagFromUrl 支持绝对/相对/编码 tag 并拒绝非法地址', () => {
  assert.deepEqual(
    parseReleaseTagFromUrl('https://github.com/zfdang/hongguo-open-player/releases/tag/v1.19.0'),
    {
      tag_name: 'v1.19.0',
      html_url: 'https://github.com/zfdang/hongguo-open-player/releases/tag/v1.19.0',
      published_at: null,
    },
  );
  assert.deepEqual(
    parseReleaseTagFromUrl('/zfdang/hongguo-open-player/releases/tag/v1.20.0'),
    {
      tag_name: 'v1.20.0',
      html_url: 'https://github.com/zfdang/hongguo-open-player/releases/tag/v1.20.0',
      published_at: null,
    },
  );
  assert.deepEqual(
    parseReleaseTagFromUrl('https://github.com/zfdang/hongguo-open-player/releases/tag/%761.20.1'),
    {
      tag_name: 'v1.20.1',
      html_url: 'https://github.com/zfdang/hongguo-open-player/releases/tag/%761.20.1',
      published_at: null,
    },
  );
  assert.equal(parseReleaseTagFromUrl('https://example.com/zfdang/hongguo-open-player/releases/tag/v1.19.0'), null);
  assert.equal(parseReleaseTagFromUrl('http://github.com/zfdang/hongguo-open-player/releases/tag/v1.19.0'), null);
  assert.equal(parseReleaseTagFromUrl('https://github.com/zfdang/hongguo-open-player/releases'), null);
  assert.equal(parseReleaseTagFromUrl('https://github.com/zfdang/hongguo-open-player/releases/tag/not-a-version'), null);
});

test('fetchLatestRelease 在 API 403 限流时自动回退到 HEAD 重定向解析', async () => {
  const calls = [];
  const fetchMock = async (url, init = {}) => {
    calls.push({ url, init });
    if (url === GITHUB_LATEST_API) {
      return {
        ok: false,
        status: 403,
        headers: new Headers({ 'x-ratelimit-remaining': '0' }),
        body: { cancel: async () => {} },
      };
    }
    return {
      ok: false,
      status: 302,
      headers: new Headers({
        location: 'https://github.com/zfdang/hongguo-open-player/releases/tag/v1.19.0',
      }),
      body: { cancel: async () => {} },
    };
  };
  const payload = await fetchLatestRelease(fetchMock);
  assert.deepEqual(payload, {
    tag_name: 'v1.19.0',
    html_url: 'https://github.com/zfdang/hongguo-open-player/releases/tag/v1.19.0',
    published_at: null,
  });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, RELEASE_PAGE_URL);
  assert.equal(calls[1].init.method, 'HEAD');
  assert.equal(calls[1].init.redirect, 'manual');
});

test('fetchLatestRelease 在 API 网络异常时回退到重定向后的 response.url', async () => {
  const fetchMock = async (url) => {
    if (url === GITHUB_LATEST_API) throw new Error('network error');
    return {
      ok: true,
      status: 200,
      url: 'https://github.com/zfdang/hongguo-open-player/releases/tag/v1.19.2',
      headers: new Headers(),
      body: { cancel: async () => {} },
    };
  };
  const payload = await fetchLatestRelease(fetchMock);
  assert.deepEqual(payload, {
    tag_name: 'v1.19.2',
    html_url: 'https://github.com/zfdang/hongguo-open-player/releases/tag/v1.19.2',
    published_at: null,
  });
});

test('fetchLatestRelease 在 403/429 限流且回退失败时抛出 UPDATE_RATE_LIMITED', async () => {
  for (const [status, headerObj] of [
    [403, { 'x-ratelimit-remaining': '0' }],
    [429, {}],
  ]) {
    const fetchMock = async (url) => {
      if (url === GITHUB_LATEST_API) {
        return { ok: false, status, headers: new Headers(headerObj), body: { cancel: async () => {} } };
      }
      return { ok: false, status: 500, headers: new Headers(), body: { cancel: async () => {} } };
    };
    await assert.rejects(
      fetchLatestRelease(fetchMock),
      (err) => err.code === 'UPDATE_RATE_LIMITED' && err.rateLimited === true && err.status === status,
    );
  }
});

test('fetchLatestRelease 仅凭响应体限流提示也能识别 403 次级限流', async () => {
  const fetchMock = async (url) => {
    if (url === GITHUB_LATEST_API) {
      return {
        ok: false,
        status: 403,
        headers: new Headers(),
        text: async () => JSON.stringify({ message: 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.' }),
        body: { cancel: async () => {} },
      };
    }
    return { ok: false, status: 503, headers: new Headers(), body: { cancel: async () => {} } };
  };
  await assert.rejects(
    fetchLatestRelease(fetchMock),
    (err) => err.code === 'UPDATE_RATE_LIMITED' && err.rateLimited === true,
  );
});

test('fetchLatestRelease 将非本模块错误码归一为 UPDATE_CHECK_FAILED', async () => {
  const fetchMock = async () => {
    throw Object.assign(new Error('The operation was aborted due to timeout'), { code: 23 });
  };
  await assert.rejects(
    fetchLatestRelease(fetchMock),
    (err) => err.code === 'UPDATE_CHECK_FAILED' && err.rateLimited === undefined,
  );
});

test('fetchLatestReleaseFromRedirect 解析失败时抛出 UPDATE_CHECK_FAILED', async () => {
  await assert.rejects(
    fetchLatestReleaseFromRedirect(async () => ({ ok: false, status: 200, headers: new Headers(), url: RELEASE_PAGE_URL })),
    (err) => err.code === 'UPDATE_CHECK_FAILED' && /重定向解析失败/.test(err.message),
  );
});
