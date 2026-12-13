/* CORE-07 (phía dashboard): so sánh phiên bản, nhận ra agent cũ, ẩn loại app không được hỗ trợ. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENT_MIN, verCmp, agentInfo, visibleTypes, hasFeature } from '../assets/js/agent.js';
import { installFakeDom } from './fake-dom.mjs';

test('AGENT_MIN là 0.9.0', () => {
  assert.equal(AGENT_MIN, '0.9.0');
});

test('verCmp so sánh số x.y.z, phần thiếu hoặc không phải số tính là 0', () => {
  assert.ok(verCmp('0.8.2', '0.9.0') < 0);
  assert.equal(verCmp('0.9.0', '0.9.0'), 0);
  assert.ok(verCmp('0.10.0', '0.9.0') > 0, '0.10.0 mới hơn 0.9.0 (so số, không so chuỗi)');
  assert.equal(verCmp('0.9', '0.9.0'), 0);
  assert.equal(verCmp(undefined, '0.0.0'), 0);
  assert.equal(verCmp('abc', '0.0.0'), 0);
  assert.ok(verCmp(null, '0.9.0') < 0);
});

test('agent 0.8.2 không báo types: cũ, lùi về static + python', () => {
  const i = agentInfo({ version: '0.8.2' });
  assert.equal(i.old, true);
  assert.equal(i.unknown, false);
  assert.deepEqual(i.types, ['static', 'python']);
});

test('agent 0.9.0 có types và schema: không cũ, giữ nguyên types', () => {
  const i = agentInfo({ version: '0.9.0', types: ['static', 'python'], schema: 2 });
  assert.equal(i.old, false);
  assert.equal(i.schema, 2);
  assert.deepEqual(i.types, ['static', 'python']);
  assert.equal(agentInfo({ version: '0.8.9', types: ['static'] }).old, true, 'version thấp hơn AGENT_MIN vẫn là cũ dù có types');
  assert.equal(agentInfo({ version: '0.9.0' }).old, true, 'không có types vẫn là cũ');
});

test('chưa có status: unknown, không cảnh báo, không có type', () => {
  for (const st of [null, undefined]) {
    const i = agentInfo(st);
    assert.equal(i.unknown, true);
    assert.equal(i.old, false);
    assert.deepEqual(i.types, []);
  }
});

test('visibleTypes ẩn loại agent không hỗ trợ, agent cũ và chưa biết thì giữ nguyên', () => {
  const wanted = ['static', 'python'];
  assert.deepEqual(visibleTypes({ version: '0.9.0', types: ['static'] }, wanted), ['static']);
  assert.deepEqual(visibleTypes({ version: '0.9.0', types: [] }, wanted), []);
  assert.deepEqual(visibleTypes({ version: '0.8.2' }, wanted), ['static', 'python']);
  assert.deepEqual(visibleTypes(null, wanted), ['static', 'python']);
  assert.deepEqual(wanted, ['static', 'python'], 'không sửa mảng đầu vào');
});

test('mẫu Thêm app: đủ static + python thì y hệt mẫu hiện tại, thiếu loại nào thì bỏ khối của loại đó', async () => {
  const dom = installFakeDom();
  try {
    const { newAppTemplate } = await import('../assets/js/apps.js');
    const full = newAppTemplate(['static', 'python']);
    for (const k of ['static', 'spa', 'build', 'python', 'proxy', 'health']) assert.ok(k in full, k);
    assert.equal(JSON.stringify(newAppTemplate(['static', 'python'])), JSON.stringify(full), 'ổn định, không phụ thuộc thứ tự gọi');
    const onlyStatic = newAppTemplate(['static']);
    assert.ok(!('python' in onlyStatic) && !('proxy' in onlyStatic) && !('health' in onlyStatic));
    assert.ok('static' in onlyStatic && 'build' in onlyStatic && 'spa' in onlyStatic);
    const onlyPython = newAppTemplate(['python']);
    assert.ok(!('static' in onlyPython) && !('build' in onlyPython) && !('spa' in onlyPython));
    assert.ok('python' in onlyPython && 'proxy' in onlyPython && 'health' in onlyPython);
    assert.ok('name' in onlyPython && 'domain' in onlyPython && 'repo' in onlyPython, 'trường chung luôn còn');
  } finally { dom.dispose(); }
});

test('hasFeature: chưa biết trạng thái thì cho thử, agent 0.9.0 không có features thì false, có thì tra theo tên', () => {
  assert.equal(hasFeature(null, 'calls'), true);
  assert.equal(hasFeature({ version: '0.9.0' }, 'calls'), false);
  assert.equal(hasFeature({ features: ['calls'] }, 'calls'), true);
  assert.equal(hasFeature({ features: ['calls'] }, 'ram'), false);
  assert.equal(AGENT_MIN, '0.9.0', 'AGENT_MIN không đổi: agent 0.9.0 vẫn dùng được');
});
