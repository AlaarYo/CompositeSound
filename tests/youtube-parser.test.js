const test = require('node:test');
const assert = require('node:assert/strict');

const {
  extractJsonObjectAfter,
  extractYtCfg,
  parseCookiesText,
  generateSapisidHash,
  parseTracklistFromText,
  parseBrowseItems,
  parseCommentsResponse,
} = require('../src/youtube-service');

test('extractJsonObjectAfter extrait un objet JSON malgré accolades imbriquées et chaînes avec };', () => {
  const html =
    '<script>var ytInitialData = {"title":"Mix }; test \\"quote\\"","nested":{"a":1,"b":[1,2]}};var x=1;</script>';
  const parsed = extractJsonObjectAfter(html, 'var ytInitialData = ');
  assert.deepEqual(parsed, {
    title: 'Mix }; test "quote"',
    nested: { a: 1, b: [1, 2] },
  });
});

test('extractYtCfg fusionne plusieurs appels ytcfg.set', () => {
  const html = `
    <script>ytcfg.set({"INNERTUBE_API_KEY":"AIzaTest","LOGGED_IN":true});</script>
    <script>ytcfg.set({"INNERTUBE_CLIENT_VERSION":"2.20250301.00.00","HL":"fr"});</script>
  `;
  const cfg = extractYtCfg(html);
  assert.equal(cfg.INNERTUBE_API_KEY, 'AIzaTest');
  assert.equal(cfg.LOGGED_IN, true);
  assert.equal(cfg.INNERTUBE_CLIENT_VERSION, '2.20250301.00.00');
  assert.equal(cfg.HL, 'fr');
});

test('parseTracklistFromText extrait différents formats de timestamps et ignore < 2 pistes', () => {
  const desc = `
    Description intro
    00:00 The Roost - Animal Crossing
    [01:25] - Greetings - Pilotredsun
    1:02:30 Adieu - The Seatbelts
    Nightcall - 1:07:00
  `;
  const tracks = parseTracklistFromText(desc);
  assert.equal(tracks.length, 4);
  assert.deepEqual(tracks[0], {
    time: '00:00',
    seconds: 0,
    title: 'The Roost - Animal Crossing',
  });
  assert.deepEqual(tracks[1], {
    time: '01:25',
    seconds: 85,
    title: 'Greetings - Pilotredsun',
  });
  assert.deepEqual(tracks[2], {
    time: '1:02:30',
    seconds: 3750,
    title: 'Adieu - The Seatbelts',
  });
  assert.deepEqual(tracks[3], {
    time: '1:07:00',
    seconds: 4020,
    title: 'Nightcall',
  });

  assert.deepEqual(parseTracklistFromText('00:00 Une seule piste'), []);
});

test('generateSapisidHash respecte le format SAPISIDHASH <ts>_<sha1>', () => {
  const hash = generateSapisidHash('TEST_SAPISID', 'https://www.youtube.com', 1700000000);
  assert.match(hash, /^SAPISIDHASH 1700000000_[a-f0-9]{40}$/);
});

test('parseCookiesText supporte JSON et format Netscape cookies.txt', () => {
  const jsonText = JSON.stringify([
    { name: 'SID', value: 'abc', domain: '.youtube.com', path: '/', httpOnly: true },
  ]);
  const fromJson = parseCookiesText(jsonText);
  assert.equal(fromJson.length, 1);
  assert.equal(fromJson[0].name, 'SID');
  assert.equal(fromJson[0].httpOnly, true);

  const netscapeText = [
    '# Netscape HTTP Cookie File',
    '.youtube.com\tTRUE\t/\tTRUE\t1800000000\tSAPISID\tval123',
    '#HttpOnly_.youtube.com\tTRUE\t/\tTRUE\t1800000000\tLOGIN_INFO\tval456',
  ].join('\n');
  const fromTxt = parseCookiesText(netscapeText);
  assert.equal(fromTxt.length, 2);
  assert.equal(fromTxt[0].name, 'SAPISID');
  assert.equal(fromTxt[0].httpOnly, false);
  assert.equal(fromTxt[1].name, 'LOGIN_INFO');
  assert.equal(fromTxt[1].domain, '.youtube.com');
  assert.equal(fromTxt[1].httpOnly, true);
});

test('parseBrowseItems extrait videoRenderer, playlistRenderer, radioRenderer, lockupViewModel, chips et continuations', () => {
  const fixture = {
    header: {
      feedFilterChipBarRenderer: {
        contents: [
          { chipCloudChipRenderer: { text: { runs: [{ text: 'Tous' }] }, isSelected: true } },
          {
            chipCloudChipRenderer: {
              text: { simpleText: 'Musique' },
              navigationEndpoint: { continuationCommand: { token: 'CHIP_MUSIC_TOKEN' } },
            },
          },
          {
            chipCloudChipRenderer: {
              text: { simpleText: 'Mix' },
              navigationEndpoint: { continuationCommand: { token: 'CHIP_MIX_TOKEN' } },
            },
          },
        ],
      },
    },
    contents: {
      richGridRenderer: {
        contents: [
          {
            richItemRenderer: {
              content: {
                videoRenderer: {
                  videoId: 'vid_classic_1',
                  title: { runs: [{ text: '70s Jazz & Bossa Mix' }] },
                  ownerText: { runs: [{ text: 'Jazz Channel' }] },
                  ownerBadges: [
                    { metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_VERIFIED_ARTIST' } },
                  ],
                  lengthText: { simpleText: '45:10' },
                  viewCountText: { simpleText: '120 k vues' },
                },
              },
            },
          },
          {
            richItemRenderer: {
              content: {
                playlistRenderer: {
                  playlistId: 'PL_JAZZ_99',
                  title: { simpleText: 'City Pop Essentials' },
                  shortBylineText: { simpleText: 'Collector' },
                  videoCountText: { runs: [{ text: '32 vidéos' }] },
                },
              },
            },
          },
          {
            richItemRenderer: {
              content: {
                radioRenderer: {
                  playlistId: 'RDMM_SEED1',
                  title: { simpleText: 'Mix - Lamp' },
                  navigationEndpoint: { watchEndpoint: { videoId: 'seed_vid_1' } },
                },
              },
            },
          },
          {
            richItemRenderer: {
              content: {
                lockupViewModel: {
                  contentId: 'vid_lockup_1',
                  contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
                  metadata: {
                    lockupMetadataViewModel: {
                      title: { content: 'Late Night Ambient Mix' },
                      metadata: {
                        contentMetadataViewModel: {
                          metadataRows: [
                            { metadataParts: [{ text: { content: 'Ambient Vault' } }] },
                            {
                              metadataParts: [
                                { text: { content: '1,2 M de vues' } },
                                { text: { content: 'il y a 2 mois' } },
                              ],
                            },
                          ],
                        },
                      },
                    },
                  },
                  contentImage: {
                    thumbnailViewModel: {
                      image: { sources: [{ url: 'https://i.ytimg.com/vi/vid_lockup_1/hqdefault.jpg', width: 480 }] },
                      overlays: [
                        {
                          thumbnailOverlayBadgeViewModel: {
                            thumbnailBadges: [{ thumbnailBadgeViewModel: { text: '1:12:00' } }],
                          },
                        },
                      ],
                    },
                  },
                  rendererContext: {
                    commandContext: {
                      onTap: { innertubeCommand: { watchEndpoint: { videoId: 'vid_lockup_1' } } },
                    },
                  },
                },
              },
            },
          },
          {
            richItemRenderer: {
              content: {
                lockupViewModel: {
                  contentId: 'pod_lockup_1',
                  contentType: 'LOCKUP_CONTENT_TYPE_PODCAST',
                  metadata: {
                    lockupMetadataViewModel: {
                      title: { content: 'Podcast Tech' },
                    },
                  },
                },
              },
            },
          },
          {
            richSectionRenderer: {
              content: {
                richShelfRenderer: {
                  title: { runs: [{ text: 'Shorts' }] },
                  contents: [
                    {
                      richItemRenderer: {
                        content: {
                          shortsLockupViewModel: { entityId: 'short_xyz' },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
          {
            continuationItemRenderer: {
              continuationEndpoint: { continuationCommand: { token: 'NEXT_PAGE_TOKEN' } },
            },
          },
        ],
      },
    },
  };

  const parsed = parseBrowseItems(fixture);
  assert.equal(parsed.chips.length, 3);
  assert.equal(parsed.chips[1].label, 'Musique');
  assert.equal(parsed.chips[1].token, 'CHIP_MUSIC_TOKEN');
  assert.equal(parsed.continuationToken, 'NEXT_PAGE_TOKEN');

  assert.equal(parsed.items.length, 5);

  const vClassic = parsed.items.find((i) => i.id === 'vid_classic_1');
  assert.equal(vClassic.isOfficialArtist, true);
  assert.equal(vClassic.duree_secondes, 2710);
  assert.equal(vClassic.vues, 120000);

  const pl = parsed.items.find((i) => i.id === 'PL_JAZZ_99');
  assert.equal(pl.type, 'playlist');

  const mix = parsed.items.find((i) => i.id === 'RDMM_SEED1');
  assert.equal(mix.type, 'playlist');
  assert.equal(mix.seedVideoId, 'seed_vid_1');

  const vLockup = parsed.items.find((i) => i.id === 'vid_lockup_1');
  assert.equal(vLockup.titre, 'Late Night Ambient Mix');
  assert.equal(vLockup.channel, 'Ambient Vault');
  assert.equal(vLockup.duree_secondes, 4320);
  assert.equal(vLockup.vues, 1200000);

  const pLockup = parsed.items.find((i) => i.id === 'pod_lockup_1');
  assert.equal(pLockup.contentType, 'LOCKUP_CONTENT_TYPE_PODCAST');
});

test('parseCommentsResponse extrait les commentaires classiques et commentEntityPayload', () => {
  const fixture = {
    onResponseReceivedEndpoints: [
      {
        appendContinuationItemsAction: {
          continuationItems: [
            {
              commentThreadRenderer: {
                comment: {
                  commentRenderer: {
                    commentId: 'c1',
                    authorText: { simpleText: 'Alice' },
                    contentText: { runs: [{ text: 'Superbe mix pour travailler la nuit !' }] },
                    publishedTimeText: { runs: [{ text: 'il y a 2 semaines' }] },
                    voteCount: { simpleText: '42' },
                    authorIsChannelOwner: true,
                  },
                },
              },
            },
          ],
        },
      },
    ],
    frameworkUpdates: {
      entityBatchUpdate: {
        mutations: [
          {
            payload: {
              commentEntityPayload: {
                properties: {
                  commentId: 'c2',
                  content: { content: '08:09 Piero Piccioni est incroyable' },
                  publishedTime: 'il y a 3 jours',
                },
                author: {
                  displayName: 'Bob',
                  avatarThumbnailUrl: 'https://yt3.ggpht.com/avatar.jpg',
                  isCreator: false,
                },
                toolbar: {
                  likeCountNotliked: '19',
                },
              },
            },
          },
        ],
      },
    },
  };

  const comments = parseCommentsResponse(fixture);
  assert.equal(comments.length, 2);
  assert.equal(comments[0].author, 'Alice');
  assert.equal(comments[0].isOwner, true);
  assert.equal(comments[0].likes, '42');
  assert.equal(comments[1].author, 'Bob');
  assert.equal(comments[1].text, '08:09 Piero Piccioni est incroyable');
});

test('parseSubscribedChannels et parseChannelHeader extraient les chaînes et l’état abonné', () => {
  const { parseSubscribedChannels, parseChannelHeader } = require('../src/youtube-service');
  const channels = parseSubscribedChannels({
    contents: [
      {
        channelRenderer: {
          channelId: 'UC1234567890123456789012',
          title: { simpleText: 'doefriends' },
          thumbnail: { thumbnails: [{ url: '//yt3.ggpht.com/a.jpg' }] },
          subscriberCountText: { simpleText: '7 k abonnés' },
          navigationEndpoint: { browseEndpoint: { canonicalBaseUrl: '/@doefriends' } },
        },
      },
    ],
  });
  assert.equal(channels.length, 1);
  assert.equal(channels[0].channelId, 'UC1234567890123456789012');
  assert.equal(channels[0].avatar, 'https://yt3.ggpht.com/a.jpg');
  assert.equal(channels[0].handle, '@doefriends');

  const header = parseChannelHeader({
    metadata: {
      channelMetadataRenderer: {
        externalId: 'UC1234567890123456789012',
        title: 'doefriends',
        description: 'Music channel',
        vanityChannelUrl: 'https://www.youtube.com/@doefriends',
      },
    },
    frameworkUpdates: {
      entityBatchUpdate: {
        mutations: [{ payload: { subscriptionStateEntity: { subscribed: true } } }],
      },
    },
  });
  assert.equal(header.title, 'doefriends');
  assert.equal(header.isSubscribed, true);
});
