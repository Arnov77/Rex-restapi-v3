import './setupEnv.js';
import { describe, expect, it } from 'vitest';
import * as asahotak from '../src/modules/games/asahotak/asahotak.service.js';
import * as caklontong from '../src/modules/games/caklontong/caklontong.service.js';
import * as family100 from '../src/modules/games/family100/family100.service.js';
import * as lengkapikalimat from '../src/modules/games/lengkapiklimat/lengkapikalimat.service.js';
import * as siapakahaku from '../src/modules/games/siapakahaku/siapakahaku.service.js';
import * as susunkata from '../src/modules/games/susunkata/susunkata.service.js';
import * as tebakbendera from '../src/modules/games/tebakbendera/tebakbendera.service.js';
import * as tebakbendera2 from '../src/modules/games/tebakbendera2/tebakbendera2.service.js';
import * as tebakgambar from '../src/modules/games/tebakgambar/tebakgambar.service.js';
import * as tebakkabupaten from '../src/modules/games/tebakkabupaten/tebakkabupaten.service.js';
import * as tebakkalimat from '../src/modules/games/tebakkalimat/tebakkalimat.service.js';
import * as tebakkata from '../src/modules/games/tebakkata/tebakkata.service.js';
import * as tebakkimia from '../src/modules/games/tebakkimia/tebakkimia.service.js';
import * as tebaklirik from '../src/modules/games/tebaklirik/tebaklirik.service.js';
import * as tebaklogo from '../src/modules/games/tebaklogo/tebaklogo.service.js';
import * as tebaktebakan from '../src/modules/games/tebaktebakan/tebaktebakan.service.js';
import * as tekateki from '../src/modules/games/tekateki/tekateki.service.js';

// Each game reads data/games/<name>.json from disk. A missing or malformed
// bank only surfaces as a 503 at request time, so hit every loader once and
// assert it returns a non-empty record.
const loaders: Array<[string, () => object]> = [
  ['asahotak', asahotak.getRandomAsahotak],
  ['caklontong', caklontong.getRandomCaklontong],
  ['family100', family100.getRandomFamily100],
  ['lengkapikalimat', lengkapikalimat.getRandomLengkapikalimat],
  ['siapakahaku', siapakahaku.getRandomSiapakahaku],
  ['susunkata', susunkata.getRandomSusunkata],
  ['tebakbendera', tebakbendera.getRandomTebakbendera],
  ['tebakbendera2', tebakbendera2.getRandomTebakbendera2],
  ['tebakgambar', tebakgambar.getRandomTebakgambar],
  ['tebakkabupaten', tebakkabupaten.getRandomTebakkabupaten],
  ['tebakkalimat', tebakkalimat.getRandomTebakkalimat],
  ['tebakkata', tebakkata.getRandomTebakkata],
  ['tebakkimia', tebakkimia.getRandomTebakkimia],
  ['tebaklirik', tebaklirik.getRandomTebaklirik],
  ['tebaklogo', tebaklogo.getRandomTebaklogo],
  ['tebaktebakan', tebaktebakan.getRandomTebaktebakan],
  ['tekateki', tekateki.getRandomTekateki],
];

describe('games data files', () => {
  it.each(loaders)('%s loads a non-empty question', (_name, load) => {
    const item = load();
    expect(Object.keys(item).length).toBeGreaterThan(0);
  });
});
