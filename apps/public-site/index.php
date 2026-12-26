<?php
declare(strict_types=1);

$sv = ($_GET['lang'] ?? '') === 'sv';
$lang = $sv ? 'sv' : 'en';
$content = json_decode(file_get_contents(__DIR__ . "/home/$lang.json"), true, 64, JSON_THROW_ON_ERROR);
$meta = $content['meta'];
$nav = $content['nav'];
$base = 'https://voltura.se/air/';
$canonical = $base . ($sv ? '?lang=sv' : '');
$repo = 'https://github.com/voltura/voltura-air';
$release = $repo . '/releases/latest';
$video = 'assets/voltura-air-demo.mp4?v=20261220';
$poster = 'home/demo.webp?v=20261220';
$youtube = 'https://youtu.be/J4OQqpruCrg';
$navigation = ['watch', 'features', 'screens', 'setup'];
$more = [
    './feature-explorer/' => 'explore', './screens/' => 'library', '#compare' => 'compare',
    '#trust' => 'privacy', '#faq' => 'faq', '#source' => 'source', '#support' => 'support', '#download' => 'download',
];

function h(string $value): string
{
    return htmlspecialchars($value, ENT_QUOTES | ENT_SUBSTITUTE, 'UTF-8');
}

function icon(string $name): void
{
    echo '<svg class="icon" width="24" height="24" aria-hidden="true" focusable="false"><use href="./home/icons.svg#' . h($name) . '"/></svg>';
}

function waves(): void
{
    echo '<div class="atmosphere" aria-hidden="true"><span class="swell"></span><span class="crest"></span></div>';
}
?>
<!doctype html>
<html lang="<?= $lang ?>">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title><?= h($meta['title']) ?></title>
    <meta name="description" content="<?= h($meta['description']) ?>">
    <meta name="author" content="Voltura AB">
    <meta name="application-name" content="Voltura Air">
    <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1">
    <meta name="googlebot" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1">
    <meta name="bingbot" content="index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1">
    <meta name="theme-color" content="#050e15">
    <link rel="canonical" href="<?= h($canonical) ?>">
    <link rel="alternate" hreflang="en" href="<?= $base ?>">
    <link rel="alternate" hreflang="sv" href="<?= $base ?>?lang=sv">
    <link rel="alternate" hreflang="x-default" href="<?= $base ?>">
    <link rel="sitemap" type="application/xml" href="<?= $base ?>sitemap.xml">
    <link rel="alternate" type="text/plain" href="<?= $base ?>llms.txt" title="Voltura Air LLM summary">
    <meta property="og:type" content="website">
    <meta property="og:site_name" content="Voltura Air">
    <meta property="og:locale" content="<?= $sv ? 'sv_SE' : 'en_US' ?>">
    <meta property="og:locale:alternate" content="<?= $sv ? 'en_US' : 'sv_SE' ?>">
    <meta property="og:title" content="<?= h($meta['title']) ?>">
    <meta property="og:description" content="<?= h($meta['description']) ?>">
    <meta property="og:url" content="<?= h($canonical) ?>">
    <meta property="og:image" content="<?= $base ?>assets/voltura-air-card.jpg">
    <meta property="og:image:secure_url" content="<?= $base ?>assets/voltura-air-card.jpg">
    <meta property="og:image:type" content="image/jpeg">
    <meta property="og:image:width" content="1200">
    <meta property="og:image:height" content="630">
    <meta property="og:image:alt" content="<?= h($meta['imageAlt']) ?>">
    <meta name="twitter:card" content="summary_large_image">
    <meta name="twitter:title" content="<?= h($meta['title']) ?>">
    <meta name="twitter:description" content="<?= h($meta['description']) ?>">
    <meta name="twitter:image" content="<?= $base ?>assets/voltura-air-card.jpg">
    <meta name="twitter:image:alt" content="<?= h($meta['imageAlt']) ?>">
    <script type="application/ld+json"><?= json_encode([
        '@context' => 'https://schema.org', '@type' => 'VideoObject',
        'name' => $meta['videoName'], 'description' => $meta['videoDescription'],
        'thumbnailUrl' => $base . $poster, 'uploadDate' => '2026-12-20T09:28:50Z', 'duration' => 'PT59S',
        'contentUrl' => $base . $video, 'sameAs' => 'https://www.youtube.com/watch?v=J4OQqpruCrg',
        'inLanguage' => 'en', 'subtitleLanguage' => ['en', 'sv'],
    ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_HEX_TAG | JSON_THROW_ON_ERROR) ?></script>
    <link rel="icon" href="./assets/voltura-air-icon.svg" type="image/svg+xml">
    <link rel="icon" href="./favicon-32.png" sizes="32x32" type="image/png">
    <link rel="icon" href="./favicon-16.png" sizes="16x16" type="image/png">
    <link rel="icon" href="./favicon.ico" sizes="any">
    <link rel="apple-touch-icon" href="./apple-touch-icon.png">
    <link rel="preload" href="./home/instrument-sans.woff2" as="font" type="font/woff2" crossorigin>
    <script>
      try {
        if (localStorage.getItem('voltura-site-theme') === 'light') document.documentElement.dataset.theme = 'light';
      } catch { /* The page works with storage disabled. */ }
    </script>
    <link rel="stylesheet" href="./home/home.css?v=20261226">
    <script defer src="./home/home.js?v=20261220"></script>
  </head>
  <body id="top">
    <a class="skip" href="#main"><?= h($nav['skip']) ?></a>
    <header class="site-header">
      <div class="wrap header-inner">
        <a class="brand" href="#top" aria-label="<?= h($nav['top']) ?>">
          <img src="./assets/voltura-air-icon.svg" alt="" width="44" height="44">
          Voltura Air
        </a>
        <nav aria-label="<?= h($nav['label']) ?>">
          <?php foreach ($navigation as $id): ?>
            <a href="#<?= $id ?>"><?= h($nav[$id]) ?></a>
          <?php endforeach; ?>
          <details class="nav-menu">
            <summary>
              <span class="desktop"><?= h($nav['more']) ?><?php icon('down'); ?></span>
              <span class="mobile"><span class="sr-only"><?= h($nav['menu']) ?></span><?php icon('menu'); ?></span>
            </summary>
            <div class="menu-links">
              <?php foreach ($navigation as $id): ?>
                <a class="mobile" href="#<?= $id ?>"><?= h($nav[$id]) ?></a>
              <?php endforeach; ?>
              <?php foreach ($more as $url => $label): ?>
                <a href="<?= h($url) ?>"><?= h($nav[$label]) ?></a>
              <?php endforeach; ?>
            </div>
          </details>
        </nav>
        <div class="preferences">
          <a class="language" href="<?= $sv ? './' : './?lang=sv' ?>" hreflang="<?= $sv ? 'en' : 'sv' ?>" lang="<?= $sv ? 'en' : 'sv' ?>"
             aria-label="<?= $sv ? 'English' : 'Svenska' ?>">
            <?php icon('globe'); ?>
            <span class="desktop"><?= $sv ? 'English' : 'Svenska' ?></span>
            <span class="mobile"><?= $sv ? 'EN' : 'SV' ?></span>
          </a>
          <button type="button" class="theme-toggle" role="switch" aria-label="<?= h($nav['theme']) ?>" aria-checked="true" hidden>
            <?php icon('sun'); icon('moon'); ?>
          </button>
        </div>
      </div>
    </header>
    <main id="main">
      <div class="page-light" hidden aria-hidden="true"></div>
      <?php $hero = $content['hero']; ?>
      <section class="hero" aria-labelledby="headline">
        <?php waves(); ?>
        <div class="wrap hero-inner">
          <div class="hero-copy">
            <h1 id="headline"><?= h($hero['a']) ?><br><?= h($hero['b']) ?><span class="dot">.</span></h1>
            <p class="lede"><?= h($hero['lede']) ?></p>
            <div class="actions">
              <a class="button primary" href="<?= $release ?>"><?php icon('download'); ?><?= h($hero['download']) ?></a>
              <a class="button" href="#watch"><?php icon('play'); ?><?= h($hero['demo']) ?></a>
            </div>
            <div class="text-links">
              <a href="./feature-explorer/"><?= h($hero['explore']) ?><?php icon('arrow'); ?></a>
              <a href="#screens"><?= h($hero['screens']) ?><?php icon('arrow'); ?></a>
            </div>
          </div>
          <svg class="devices" viewBox="0 0 1580 1300" role="img" aria-label="<?= h($meta['imageAlt']) ?>">
            <defs>
              <!-- Keep the screen and controls in the frame's own coordinate system at every width. -->
              <clipPath id="phone-display">
                <path d="M64 735 Q67 672 130 674 L1124 708 Q1181 710 1182 766 L1184 1161 Q1184 1216 1125 1217 L111 1226 Q43 1226 46 1161 Z"/>
              </clipPath>
              <clipPath id="phone-video">
                <path d="M46 665 H1184 V1144 L46 1147 Z"/>
              </clipPath>
            </defs>
            <image id="device-art" href="./home/devices.webp" width="1580" height="1300" fetchpriority="high"/>
            <g clip-path="url(#phone-display)">
              <g clip-path="url(#phone-video)">
                <use href="#device-art" transform="translate(0 -69) scale(1 1.06)"/>
              </g>
              <path fill="#191f22" d="M45 1154 H108 V1226 H45 Z"/>
              <circle cx="92" cy="1188" r="25" fill="#252e32" stroke="#4b565a" stroke-width="2"/>
              <path d="M96 1179 l-9 9 9 9" fill="none" stroke="#f7f2e9" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
            </g>
          </svg>
        </div>
      </section>
      <section id="promise" class="wrap promises">
        <?php foreach ($content['promise'] as $name => $item): ?>
          <article>
            <?php icon($name); ?>
            <div><h2><?= h($item['title']) ?></h2><p><?= h($item['detail']) ?></p></div>
          </article>
        <?php endforeach; ?>
      </section>

      <?php $watch = $content['watch']; ?>
      <section id="watch" class="wrap section" aria-labelledby="watch-heading">
        <h2 id="watch-heading"><?= h($watch['title']) ?><span class="dot">.</span></h2>
        <div class="video-layout">
          <div class="watch-links">
            <p id="watch-description"><?= h($watch['lead']) ?><span class="dot">.</span></p>
            <a href="<?= $youtube ?>"><?= h($watch['youtube']) ?><?php icon('external'); ?></a>
            <a href="./<?= $video ?>"><?= h($watch['mp4']) ?><?php icon('external'); ?></a>
            <a href="https://www.youtube.com/@voltura-air" aria-describedby="guides"><?= h($watch['guides']) ?><?php icon('external'); ?></a>
            <span id="guides" class="sr-only"><?= h($watch['description']) ?></span>
          </div>
          <div class="player">
            <video controls playsinline preload="none" poster="./<?= $poster ?>"
                   aria-label="<?= h($meta['videoDescription']) ?>" aria-describedby="watch-description">
              <source src="./<?= $video ?>" type="video/mp4">
              <track kind="captions" src="./assets/voltura-air-demo.en.vtt?v=20261220" srclang="en" label="English">
              <track kind="captions" src="./assets/voltura-air-demo.sv.vtt?v=20261220" srclang="sv" label="Svenska"<?= $sv ? ' default' : '' ?>>
              <a href="./<?= $video ?>"><?= h($watch['mp4']) ?></a>
            </video>
            <button type="button" class="play" aria-label="<?= h($watch['play']) ?>" hidden><?php icon('play'); ?></button>
          </div>
        </div>
      </section>

      <?php
        $guides = [
            'screen' => 'enhanced&feature=screen', 'photo' => 'local&feature=photo',
            'webcam' => 'enhanced&feature=webcam', 'presentation' => 'enhanced&feature=presentation',
            'custom' => 'enhanced&feature=custom', 'relay' => 'relay&feature=screen',
            'text' => 'enhanced&feature=text',
        ];
      ?>
      <section id="features" class="wrap section" aria-labelledby="features-heading">
        <h2 id="features-heading"><?= h($content['featureTitle']) ?></h2>
        <p class="intro"><?= h($content['featureLead']) ?></p>
        <a class="text-link" href="./feature-explorer/"><?= h($hero['explore']) ?><?php icon('arrow'); ?></a>
        <div class="feature-list">
          <?php foreach (array_chunk($content['features'], 8, true) as $column): ?>
            <div>
              <?php foreach ($column as $id => $feature): ?>
                <details>
                  <summary><?= h($feature['title']) ?><?php icon('plus'); ?></summary>
                  <div>
                    <p><?= h($feature['body']) ?></p>
                    <?php if (isset($guides[$id])): ?>
                      <a href="./feature-explorer/?mode=<?= h($guides[$id]) ?>"><?= h($feature['link']) ?></a>
                    <?php endif; ?>
                    <?php if ($id === 'photo'): ?>
                      <a href="./feature-explorer/?mode=enhanced&amp;feature=download"><?= h($feature['back']) ?></a>
                    <?php elseif ($id === 'custom'): ?>
                      <a href="./screens/"><?= h($feature['library']) ?></a>
                    <?php elseif ($id === 'webcam'): ?>
                      <a href="https://vb-audio.com/Cable/">VB-CABLE</a>
                    <?php endif; ?>
                  </div>
                </details>
              <?php endforeach; ?>
            </div>
          <?php endforeach; ?>
        </div>
      </section>

      <?php $assistant = $content['assistant']; ?>
      <section class="wrap section split" aria-labelledby="assistant-heading">
        <div>
          <h2 id="assistant-heading"><?= h($assistant['title']) ?><span class="dot">.</span></h2>
          <p><?= h($assistant['body']) ?></p>
          <p class="fine"><?= h($assistant['note']) ?></p>
        </div>
        <div class="conversation" role="group" aria-label="<?= h($assistant['example']) ?>">
          <div class="question"><strong><?= h($assistant['you']) ?></strong><p><?= h($assistant['question']) ?></p></div>
          <div><strong><?= h($assistant['name']) ?></strong><p><?= h($assistant['start']) ?></p></div>
          <p class="working"><?= h($assistant['busy']) ?></p>
          <div><strong><?= h($assistant['name']) ?></strong><p><?= h($assistant['reply']) ?></p></div>
        </div>
      </section>

      <?php $compare = $content['compare']; ?>
      <section id="compare" class="wrap section">
        <h2><?= h($compare['title']) ?><span class="dot">.</span></h2>
        <p class="intro"><?= h($compare['intro']) ?></p>
        <p class="scroll-hint"><?= h($compare['hint']) ?></p>
        <div class="comparison-scroll" tabindex="0" role="region" aria-label="<?= h($compare['label']) ?>">
          <table>
            <caption class="sr-only"><?= h($compare['caption']) ?></caption>
            <thead>
              <tr>
                <th scope="col"><?= h($compare['capability']) ?></th>
                <th scope="col">Voltura Air</th>
                <th scope="col">Remote Mouse</th>
                <th scope="col">Monect PC Remote</th>
              </tr>
            </thead>
            <tbody>
              <?php foreach ($compare['rows'] as [$capability, $air, $remote, $monect]): ?>
                <tr>
                  <th scope="row"><?= h($capability) ?></th>
                  <td><?= h($air) ?></td>
                  <td><?= h($remote) ?></td>
                  <td><?= h($monect) ?></td>
                </tr>
              <?php endforeach; ?>
            </tbody>
          </table>
        </div>
        <p class="fine"><?= h($compare['note']) ?></p>
        <details class="references">
          <summary><?= h($compare['sources']) ?><?php icon('plus'); ?></summary>
          <ul>
            <li><a href="<?= $repo ?>/blob/main/docs/features.md"><?= h($compare['air']) ?></a></li>
            <li><a href="https://www.remotemouse.net/">Remote Mouse</a></li>
            <li><a href="https://apps.apple.com/us/app/remote-mouse/id385894596"><?= h($compare['remoteStore']) ?></a></li>
            <li><a href="https://www.monect.com/">Monect PC Remote</a></li>
            <li><a href="https://www.monect.com/subscription"><?= h($compare['premium']) ?></a></li>
            <li><a href="https://apps.apple.com/us/app/pc-remote/id919061355"><?= h($compare['monectStore']) ?></a></li>
          </ul>
        </details>
      </section>

      <?php
        $screens = $content['screens'];
        $images = [
            'host' => ['voltura-air-host.png', 'voltura-air-host-dark.png'],
            'screen' => ['voltura-air-screen-view.png', null],
            'custom' => ['voltura-air-host-custom-screens.png', 'voltura-air-host-custom-screens-dark.png'],
            'phone' => ['voltura-air-iphone.png', 'voltura-air-iphone-dark.png'],
            'couch' => ['voltura-air-iphone-kodi-dark.png', null],
            'tablet' => ['voltura-air-split.png', null],
            'files' => ['voltura-air-files.png', 'voltura-air-files-dark.png'],
        ];
      ?>
      <section id="screens" class="wrap section">
        <h2><?= h($screens['title']) ?><span class="dot">.</span></h2>
        <div class="screen-grid" role="group" aria-label="<?= h($screens['label']) ?>">
          <?php foreach ($images as $key => [$light, $dark]): ?>
            <figure class="screen-card screen-<?= $key ?>">
              <a href="./assets/<?= $light ?>" aria-label="<?= h($screens['expand'] . ' ' . $screens[$key]['caption']) ?>">
                <?php if ($dark): ?>
                  <picture>
                    <source media="(prefers-color-scheme: dark)" srcset="./assets/<?= $dark ?>">
                <?php endif; ?>
                    <img src="./assets/<?= $light ?>" loading="lazy" alt="<?= h($screens[$key]['alt']) ?>">
                <?php if ($dark): ?>
                  </picture>
                <?php endif; ?>
              </a>
              <figcaption><?= h($screens[$key]['caption']) ?></figcaption>
            </figure>
          <?php endforeach; ?>
        </div>
      </section>

      <?php $setup = $content['setup']; ?>
      <section id="setup" class="wrap section split">
        <h2><?= h($setup['title']) ?><span class="dot">.</span></h2>
        <ol class="steps">
          <?php foreach (['install', 'scan', 'tour', 'save'] as $step): ?>
            <li><?= h($setup[$step]) ?></li>
          <?php endforeach; ?>
        </ol>
      </section>
      <?php $trust = $content['trust']; ?>
      <section id="trust" class="wrap section split">
        <h2><?= h($trust['title']) ?><span class="dot">.</span></h2>
        <div>
          <p><?= h($trust['body']) ?></p>
          <ul>
            <li><?= h($trust['remove']) ?></li>
            <li><?= h($trust['choose']) ?></li>
            <li><?= h($trust['local']) ?></li>
          </ul>
          <a class="text-link" href="<?= $repo ?>/blob/main/PRIVACY.md"><?= h($trust['policy']) ?><?php icon('external'); ?></a>
        </div>
      </section>
      <section id="faq" class="wrap section split" aria-labelledby="faq-heading">
        <h2 id="faq-heading"><?= h($content['faqTitle']) ?><span class="dot">.</span></h2>
        <div class="faq-list">
          <?php foreach ($content['faq'] as $item): ?>
            <details>
              <summary><?= h($item['q']) ?><?php icon('plus'); ?></summary>
              <p><?= h($item['a']) ?></p>
            </details>
          <?php endforeach; ?>
        </div>
      </section>
      <?php $source = $content['source']; ?>
      <section id="source" class="wrap section split">
        <h2><?= h($source['title']) ?><span class="dot">.</span></h2>
        <div>
          <p><?= h($source['body']) ?></p>
          <div class="actions">
            <a class="button primary" href="<?= $repo ?>#develop-from-source"><?= h($source['dev']) ?></a>
            <a class="button" href="<?= $repo ?>/issues/new?template=feature_request.yml"><?= h($source['request']) ?></a>
          </div>
          <div class="text-links">
            <a href="<?= $repo ?>"><?= h($source['repo']) ?></a>
            <a href="<?= $repo ?>/blob/main/CONTRIBUTING.md"><?= h($source['contribute']) ?></a>
            <a href="./stats.html"><?= h($source['stats']) ?></a>
            <a href="./screens/"><?= h($source['share']) ?></a>
          </div>
        </div>
      </section>
      <?php $support = $content['support']; ?>
      <section id="support" class="wrap section split">
        <h2><?= h($support['title']) ?><span class="dot">.</span></h2>
        <div>
          <p><?= h($support['body']) ?></p>
          <div class="text-links">
            <a href="https://ko-fi.com/voltura"><?= h($support['kofi']) ?><?php icon('external'); ?></a>
            <a href="https://www.paypal.me/voltura"><?= h($support['paypal']) ?><?php icon('external'); ?></a>
          </div>
        </div>
      </section>
      <?php $download = $content['download']; ?>
      <section id="download" class="download">
        <?php waves(); ?>
        <div class="wrap">
          <h2><?= h($download['title']) ?><br><?= h($download['system']) ?><span class="dot">.</span></h2>
          <p class="choice"><?= h($download['choice']) ?></p>
          <p><?= h($download['dotnet']) ?></p>
          <p class="fine"><?= h($download['signing']) ?></p>
          <a class="button primary" href="<?= $release ?>"><?php icon('download'); ?><?= h($download['cta']) ?></a>
          <div class="badges" role="group" aria-label="<?= h($download['badges']) ?>">
            <a href="https://sourceforge.net/projects/voltura-air/">
              <img src="./assets/sourceforge-users-love-us.svg" alt="SourceForge Users Love Us" width="95" height="95" loading="lazy">
            </a>
            <a href="https://sourceforge.net/projects/voltura-air/">
              <img src="./assets/sourceforge-rising-star.svg" alt="SourceForge Rising Star" width="95" height="95" loading="lazy">
            </a>
          </div>
        </div>
      </section>
    </main>
    <?php $footer = $content['footer']; ?>
    <footer class="wrap">
      <a href="https://voltura.se/" aria-label="<?= h($footer['voltura']) ?>">Voltura AB</a>
      <a href="<?= $repo ?>">GitHub</a>
      <a href="https://www.youtube.com/@voltura-air">YouTube</a>
      <a href="https://www.instagram.com/volturaair/">Instagram</a>
      <a href="<?= $repo ?>/blob/main/PRIVACY.md"><?= h($nav['privacy']) ?></a>
      <a href="./sitemap.php"><?= h($footer['sitemap']) ?></a>
      <a href="./stats.html"><?= h($source['stats']) ?></a>
      <a href="<?= $repo ?>/blob/main/LICENSE"><?= h($footer['license']) ?></a>
      <a href="<?= $repo ?>/blob/main/THIRD-PARTY-NOTICES.md"><?= h($footer['third']) ?></a>
      <a href="https://www.linkedin.com/in/joakim-voltura/">LinkedIn</a>
      <a href="https://ko-fi.com/voltura">Ko-fi</a>
      <a href="https://www.paypal.me/voltura">PayPal</a>
      <a href="https://air.voltura.se/">air.voltura.se</a>
    </footer>
    <dialog aria-labelledby="picture-title">
      <div>
        <strong id="picture-title"></strong>
        <form method="dialog">
          <button type="submit" aria-label="<?= h($screens['close']) ?>"><?php icon('close'); ?></button>
        </form>
      </div>
      <div class="enlarged"></div>
    </dialog>
  </body>
</html>
