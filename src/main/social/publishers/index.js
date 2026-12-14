'use strict';
const { createYouTubePublisher } = require('./youtube');
const { createXPublisher } = require('./x');
const { createStub } = require('./stubs');

// -> { youtube, x, instagram, tiktok, linkedin }, each { publish(target, post, account, ctx) }.
// A platform's real publisher replaces its stub here when its connect service lands.
function createPublishers(deps) {
  return {
    youtube: createYouTubePublisher(deps),
    x: createXPublisher(deps),
    instagram: createStub('instagram'),
    tiktok: createStub('tiktok'),
    linkedin: createStub('linkedin')
  };
}

module.exports = { createPublishers };
