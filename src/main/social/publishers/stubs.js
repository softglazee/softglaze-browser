'use strict';
// Instagram, TikTok and LinkedIn publishers arrive with their connect service (the SoftGlaze relay). Until an
// account of that platform can be connected, nothing can be queued for it; if one somehow reaches here the post
// fails with a clear, non-retryable error instead of silently doing nothing. Their option schemas already live in
// posts/rules.js (OPTION_SCHEMAS), so the composer is complete today.
const { PublishError } = require('./errors');

function createStub(platform) {
  return {
    platform,
    async publish() {
      throw new PublishError(`Posting to ${platform} is not connected yet. It needs the SoftGlaze connect service, which is coming soon.`, { code: 'NOT_CONNECTED_YET' });
    }
  };
}

module.exports = { createStub };
