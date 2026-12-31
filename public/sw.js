const CACHE_NAME = 'oregon-trail-kaplay-v8-hyperfall-polish';
const STATIC_ASSETS = [
  '/',
  '/index.html',
  '/engine.js',
  '/main.js',
  '/render-mode.mjs',
  '/version.json',
  '/lib/assets.mjs',
  '/three/active.mjs', // tiny, no three.js: every world scene imports it, 2D included
  '/vendor/kaplay.mjs',
  '/html2canvas.min.js',
  '/manifest.json',
  '/fonts/ibm-plex-mono-400.ttf',
  '/fonts/ibm-plex-mono-700.ttf',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/scenes/loading.js',
  '/scenes/title.js',
  '/scenes/profession.js',
  '/scenes/names.js',
  '/scenes/tone.js',
  '/scenes/store.js',
  '/scenes/travel.js',
  '/scenes/event.js',
  '/scenes/landmark.js',
  '/scenes/river.js',
  '/scenes/death.js',
  '/scenes/hunting.js',
  '/scenes/arrival.js',
  '/scenes/wipe.js',
  '/scenes/newspaper.js',
  '/scenes/share.js',
  // main.js and the hunting screen import these and stop without them.
  '/lib/wait-line.mjs',
  '/lib/hunt-plan.mjs',
  '/lib/hunt-field.mjs',
  '/lib/hunt-sight.mjs',
  '/lib/game-sprites.mjs',
];
const OPTIONAL_ASSETS = [
  '/lib/palette.mjs', // draw.mjs re-exports; must load before draw offline
  '/lib/draw.mjs',
  '/lib/hud.mjs',
  '/lib/input.mjs',
  '/lib/curtain.mjs',
  '/lib/pause.mjs',
  '/lib/ledger.mjs',
  '/lib/tone.mjs',
  '/assets/title-hero.png', // WS4 title still; allSettled if missing
  '/assets/art/convoy/wagon_body.svg',
  '/assets/art/convoy/wagon_wheel_rear.svg',
  '/assets/art/convoy/wagon_wheel_front.svg',
  '/assets/art/convoy/ox_sheet.svg',
  '/assets/art/convoy/pioneer_leader_sheet.svg',
  '/assets/art/convoy/pioneer_companion_sheet.svg',
  '/assets/art/scenery/tree_cottonwood.svg',
  '/assets/art/scenery/tree_pine.svg',
  '/assets/art/wildlife/bison.svg',
  '/assets/art/wildlife/deer.svg',
  '/assets/art/wildlife/deer_doe.svg',
  '/assets/art/wildlife/rabbit.svg',
  '/assets/art/landmarks/chimney_rock.svg',
  '/assets/art/landmarks/fort_laramie.svg',
  '/assets/art/landmarks/independence_rock.svg',
  '/assets/art/landmarks/willamette_arrival.svg',
  '/assets/art/river/river_ferry.svg',
  '/tombstone.js', // loaded by the death screen when the player asks for the picture
  // The 3D world is the game, so it is stored for offline play like the rest.
  // In this list a file that fails to download costs the 3D world on that
  // visit, never the install. test/frontend/sw-3d-files.test.ts keeps the list
  // in step with the folders. The 2D backup's paintings (/assets/overland/*)
  // are not listed: the fetch handler below stores them if they are ever asked
  // for, so a 3D player never downloads them. The same goes for the 2D hunt's
  // pictures (/assets/game/*).
  '/vendor/three/three.module.js',
  '/vendor/three/jsm/loaders/GLTFLoader.js',
  '/vendor/three/jsm/postprocessing/EffectComposer.js',
  '/vendor/three/jsm/postprocessing/MaskPass.js',
  '/vendor/three/jsm/postprocessing/OutputPass.js',
  '/vendor/three/jsm/postprocessing/Pass.js',
  '/vendor/three/jsm/postprocessing/RenderPass.js',
  '/vendor/three/jsm/postprocessing/ShaderPass.js',
  '/vendor/three/jsm/postprocessing/UnrealBloomPass.js',
  '/vendor/three/jsm/shaders/CopyShader.js',
  '/vendor/three/jsm/shaders/LuminosityHighPassShader.js',
  '/vendor/three/jsm/shaders/OutputShader.js',
  '/vendor/three/jsm/utils/BufferGeometryUtils.js',
  '/lib/segments.mjs',
  '/lib/audio.mjs',
  '/three/bootstrap.mjs',
  '/three/camp.mjs',
  '/three/fps-gate.mjs',
  '/three/game-animals.mjs',
  '/three/grass.mjs',
  '/three/hero-models.mjs',
  '/three/landmarks.mjs',
  '/three/markers.mjs',
  '/three/models.mjs',
  '/three/scenery.mjs',
  '/three/scenery-textures.mjs',
  '/three/sky.mjs',
  '/three/terrain.mjs',
  '/three/textures.mjs',
  '/three/vfx.mjs',
  '/three/water.mjs',
  '/assets/models/wagon.glb',
  '/assets/models/ox.glb',
  '/assets/models/pioneer-man.glb',
  '/assets/models/pioneer-woman.glb',
  '/assets/models/deer.glb',
  '/assets/models/bison.glb',
  '/assets/models/rabbit.glb',
];

// Skip the browser's own HTTP cache. /lib/* was once served as immutable for a
// year, so a plain fetch here can refill this cache with modules older than the
// scenes that import them, and the game then stops at a blank screen.
const fresh = (path) => new Request(path, { cache: 'reload' });

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME)
      .then(async (cache) => {
        await cache.addAll(STATIC_ASSETS.map(fresh));
        // Optional assets may 404 between commit landings; allSettled tolerates it.
        await Promise.allSettled(OPTIONAL_ASSETS.map((a) => cache.add(fresh(a))));
      })
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((names) =>
      Promise.all(
        names
          .filter((name) => name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);

  // Only cache same-origin requests
  if (url.origin !== self.location.origin) return;

  // Never cache API calls
  if (url.pathname.startsWith('/api/')) return;

  e.respondWith(
    caches.match(e.request).then((cached) => {
      if (cached) return cached;
      // 'no-cache' revalidates with the host, for the same reason as fresh().
      const live = e.request.mode === 'navigate' ? fetch(e.request) : fetch(e.request, { cache: 'no-cache' });
      return live.then((response) => {
        // The host answers a missing file with the home page and a 200. Caching
        // that under a script's or model's name would break it for the whole
        // life of this cache, so web pages are kept only for page visits.
        const isPage = (response.headers.get('content-type') || '').includes('text/html');
        if (response.ok && (!isPage || e.request.mode === 'navigate')) {
          const clone = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(e.request, clone));
        }
        return response;
      });
    }).catch(() => {
      // Offline fallback for navigation
      if (e.request.mode === 'navigate') {
        return caches.match('/index.html');
      }
    })
  );
});
