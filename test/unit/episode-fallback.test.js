const { test } = require('node:test');
const assert = require('node:assert/strict');
const hongguo = require('../../src/server/native/hongguo');
const openhongguoPath = require.resolve('../../src/server/native/openhongguo-source');
const openhongguo = require(openhongguoPath);

test('episode list falls back to App detail only after web and openhongguo fail', async () => {
  const originalWeb = hongguo.fetchEpisodeListFromWeb;
  const originalApp = hongguo.fetchAppDetailEpisodeList;
  const originalOpen = openhongguo.fetchOpenhongguoEpisodeList;
  const calls = [];
  const appResult = { series_id: '123', source: 'app', episodes: [{ vid: '9001', vid_index: 1 }] };
  hongguo.fetchEpisodeListFromWeb = async () => { calls.push('web'); throw new Error('官网页面未返回目录数据'); };
  openhongguo.fetchOpenhongguoEpisodeList = async () => {
    calls.push('openhongguo');
    throw Object.assign(new Error('anonymous response was empty'), { code: 'ANONYMOUS_LIMITED' });
  };
  hongguo.fetchAppDetailEpisodeList = async () => { calls.push('app'); return appResult; };
  try {
    const result = await hongguo.fetchEpisodeListFresh('123');
    assert.equal(result, appResult);
    assert.deepEqual(calls, ['web', 'openhongguo', 'app']);
  } finally {
    hongguo.fetchEpisodeListFromWeb = originalWeb;
    hongguo.fetchAppDetailEpisodeList = originalApp;
    openhongguo.fetchOpenhongguoEpisodeList = originalOpen;
  }
});

test('episode list stops at the first successful channel', async () => {
  const originalWeb = hongguo.fetchEpisodeListFromWeb;
  const originalApp = hongguo.fetchAppDetailEpisodeList;
  const originalOpen = openhongguo.fetchOpenhongguoEpisodeList;
  const calls = [];
  hongguo.fetchEpisodeListFromWeb = async () => { calls.push('web'); throw new Error('官网失败'); };
  openhongguo.fetchOpenhongguoEpisodeList = async () => { calls.push('openhongguo'); return { source: 'openhongguo' }; };
  hongguo.fetchAppDetailEpisodeList = async () => { calls.push('app'); return { source: 'app' }; };
  try {
    const result = await hongguo.fetchEpisodeListFresh('123');
    assert.equal(result.source, 'openhongguo');
    assert.deepEqual(calls, ['web', 'openhongguo']);
  } finally {
    hongguo.fetchEpisodeListFromWeb = originalWeb;
    hongguo.fetchAppDetailEpisodeList = originalApp;
    openhongguo.fetchOpenhongguoEpisodeList = originalOpen;
  }
});

test('episode list error reports all three failed channels', async () => {
  const originalWeb = hongguo.fetchEpisodeListFromWeb;
  const originalApp = hongguo.fetchAppDetailEpisodeList;
  const originalOpen = openhongguo.fetchOpenhongguoEpisodeList;
  hongguo.fetchEpisodeListFromWeb = async () => { throw new Error('官网失败'); };
  openhongguo.fetchOpenhongguoEpisodeList = async () => { throw new Error('匿名通道失败'); };
  hongguo.fetchAppDetailEpisodeList = async () => { throw new Error('App 详情失败'); };
  try {
    await assert.rejects(hongguo.fetchEpisodeListFresh('123'), error => {
      assert.match(error.message, /官网数据源/);
      assert.match(error.message, /openhongguo/);
      assert.match(error.message, /App 详情/);
      return true;
    });
  } finally {
    hongguo.fetchEpisodeListFromWeb = originalWeb;
    hongguo.fetchAppDetailEpisodeList = originalApp;
    openhongguo.fetchOpenhongguoEpisodeList = originalOpen;
  }
});
