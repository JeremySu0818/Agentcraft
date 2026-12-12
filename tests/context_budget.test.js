import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
    estimateTokens,
    inferDefaultContextWindow,
    getModelContextInfo,
    isContextLengthError,
    parseContextLimitFromError,
    recordContextLimitError,
    calibrateTokenEstimator
} from '../src/models/context_limits.js';
import { chunkTextByCapacity } from '../src/agent/autonomy/store.js';

test('estimateTokens distinguishes CJK density from ASCII without fixed char shortcuts', () => {
    const english = 'Build an oak bridge across the river.';
    const chinese = '請在河流上方建造一座橡木拱橋並放上火把照明。';
    const enTokens = estimateTokens(english);
    const zhTokens = estimateTokens(chinese);
    assert.ok(enTokens < english.length);
    assert.ok(zhTokens >= chinese.length);
});

test('getModelContextInfo resolves configured, family-inferred, and runtime-learned limits in priority order', () => {
    const claudeModel = { constructor: { prefix: 'anthropic' }, model_name: 'claude-sonnet-4-6' };
    const geminiModel = { constructor: { prefix: 'google' }, model_name: 'gemini-2.5-flash' };
    const qwenCustom = { constructor: { prefix: 'openai' }, model_name: 'Qwen4-35B-A3B-Fast', url: 'https://example.invalid/v1' };
    const ollamaConfigured = { constructor: { prefix: 'ollama' }, model_name: 'qwen3:8b', params: { num_ctx: 16384 } };

    assert.equal(inferDefaultContextWindow(claudeModel), 200000);
    assert.equal(inferDefaultContextWindow(geminiModel), 1048576);
    assert.equal(inferDefaultContextWindow(qwenCustom), 131072);
    assert.equal(getModelContextInfo(ollamaConfigured).contextWindow, 16384);

    // Runtime learned error limit overrides optimistic inference
    const err = Object.assign(new Error("This model's maximum context length is 32768 tokens."), { code: 'context_length_exceeded' });
    assert.equal(isContextLengthError(err), true);
    assert.equal(parseContextLimitFromError(err), 32768);
    recordContextLimitError(qwenCustom, err, 40000);
    assert.ok(getModelContextInfo(qwenCustom).contextWindow < 32768);

    // Calibration scales upward when actual input tokens exceed estimate, never downward below 1
    calibrateTokenEstimator(claudeModel, 1000, 1500);
    assert.ok(getModelContextInfo(claudeModel).calibration > 1.4);
});

test('chunkTextByCapacity dynamically fits capacity without fixed limits and preserves UTF-16 surrogate pairs', () => {
    const bricks = '🧱'.repeat(1500);
    const ranges = chunkTextByCapacity(bricks, { maxTokens: 400 });
    assert.ok(ranges.length > 1);
    assert.equal(ranges.map(r => r.text).join(''), bricks);
    for (const r of ranges) {
        assert.ok(estimateTokens(r.text) <= 400);
        // No unpaired surrogates at chunk boundaries
        assert.equal(Buffer.from(r.text, 'utf8').toString('utf8'), r.text);
    }
    const single = chunkTextByCapacity('Short mission', { maxTokens: 4000 });
    assert.equal(single.length, 1);
    assert.equal(single[0].text, 'Short mission');
});
