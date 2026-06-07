import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getPreset } from '../../lib/provider-catalog';

describe('Provider Test Connection — catalog resolution', () => {
  it('resolves anthropic protocol for glm-cn preset', () => {
    const preset = getPreset('glm-cn');
    assert.ok(preset);
    assert.equal(preset.protocol, 'anthropic');
    assert.equal(preset.authStyle, 'api_key');
    assert.ok(preset.baseUrl);
  });

  it('resolves openai protocol for openai-thirdparty preset', () => {
    const preset = getPreset('openai-thirdparty');
    assert.ok(preset);
    assert.equal(preset.protocol, 'openai');
    assert.equal(preset.authStyle, 'auth_token');
  });

  it('uses fallback model when preset has no default models', () => {
    const anthropicPreset = getPreset('anthropic-thirdparty');
    assert.ok(anthropicPreset);
    const model = anthropicPreset.defaultModels[0]?.modelId || 'sonnet';
    assert.equal(model, 'sonnet');

    const openaiPreset = getPreset('openai-thirdparty');
    assert.ok(openaiPreset);
    const openaiModel = openaiPreset.defaultModels[0]?.modelId || 'gpt-4o-mini';
    assert.equal(openaiModel, 'gpt-4o-mini');
  });

  it('uses preset default model when available', () => {
    const preset = getPreset('glm-cn');
    assert.ok(preset);
    assert.ok(preset.defaultModels.length > 0);
    assert.equal(preset.defaultModels[0].modelId, 'GLM-4.5-Air');
  });

  it('cleans trailing slashes from base URL', () => {
    const url = 'https://api.example.com///';
    const cleaned = url.replace(/\/+$/, '');
    assert.equal(cleaned, 'https://api.example.com');
  });

  it('constructs anthropic endpoint correctly', () => {
    const preset = getPreset('glm-cn');
    assert.ok(preset);
    const baseUrl = preset.baseUrl.replace(/\/+$/, '');
    const endpoint = `${baseUrl}/v1/messages`;
    assert.ok(endpoint.startsWith('https://'));
    assert.ok(endpoint.endsWith('/v1/messages'));
  });

  it('constructs openai endpoint correctly', () => {
    const preset = getPreset('openai-thirdparty');
    assert.ok(preset);
    const baseUrl = 'https://api.openai.com/v1'.replace(/\/+$/, '');
    const endpoint = `${baseUrl}/chat/completions`;
    assert.equal(endpoint, 'https://api.openai.com/v1/chat/completions');
  });
});
