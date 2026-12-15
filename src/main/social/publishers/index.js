'use strict';
const { createYouTubePublisher } = require('./youtube');
const { createXPublisher } = require('./x');
const { createInstagramPublisher } = require('./instagram');
const { createTikTokPublisher } = require('./tiktok');
const { createLinkedInPublisher } = require('./linkedin');

// -> { youtube, x, instagram, tiktok, linkedin }, each { publish(target, post, account, ctx) }.
// deps: { fetch, files?, mediaHost? (temporary public video URL, for Instagram Login), sleep?, now? }
function createPublishers(deps) {
  return {
    youtube: createYouTubePublisher(deps),
    x: createXPublisher(deps),
    instagram: createInstagramPublisher(deps),
    tiktok: createTikTokPublisher(deps),
    linkedin: createLinkedInPublisher(deps)
  };
}

module.exports = { createPublishers };
