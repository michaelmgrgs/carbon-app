// Builds the service pages of carbonegypt.com from one template.
// Run:  node website-tools/build-pages.js
// Writes website/classes/<slug>.html and website/online-coaching.html.
// Edit the copy below, run again, commit the HTML.
const fs = require('fs');
const path = require('path');

const WEB = path.join(__dirname, '..', 'website');
const IOS = 'https://apps.apple.com/app/carbon-egypt/id6820280898';
const ANDROID = 'https://play.google.com/store/apps/details?id=com.carbon.gym';
const DM = 'https://ig.me/m/carbon.egypt';

const CLASSES = [
  {
    slug: 'bootcamp', name: 'Bootcamp', level: 'All levels', img: 'svc-bootcamp.jpg',
    tagline: 'Where fitness meets fun. Burn fat, tone up and build a healthier lifestyle.',
    about: [
      'Bootcamp is the easiest way to start at Carbon. Every class is a full-body workout that mixes cardio, bodyweight moves, kettlebells, boxes and plates, done together as a group.',
      'A coach runs the whole hour: shows every movement, gives you an easier or harder version, and keeps the energy up. You never have to plan anything. Just show up and move.',
    ],
    work: ['Full-body conditioning', 'Fat burn and stamina', 'Basic strength with kettlebells and plates', 'Moving well, with good technique'],
    forWho: 'New to training, coming back after a break, or just want a fun, sweaty workout with good people. Every move can be scaled, so you can start at any fitness level.',
  },
  {
    slug: 'box', name: 'Box', level: 'Advanced', img: 'svc-box.jpg',
    tagline: 'Weightlifting, advanced skills and conditioning. This is where you grow.',
    about: [
      'Box is our CrossFit class for athletes who want more. Each session builds strength, sharpens Olympic lifting and gymnastics skills, and finishes with a workout that tests your engine.',
      'The programming runs in progressions, so your lifts and skills keep moving week after week. Your coach watches your technique and tells you when to add weight.',
    ],
    work: ['Olympic lifting: snatch, clean and jerk', 'Strength: squats, deadlifts, presses', 'Gymnastics skills', 'Hard conditioning workouts'],
    forWho: 'Athletes with a solid base who know the main lifts, competitors, and Bootcamp members ready for the next step. Not sure you are ready? Ask a coach.',
  },
  {
    slug: 'hyrox', name: 'HYROX', level: 'Race training', img: 'svc-hyrox.jpg',
    tagline: 'Running plus functional stations. Build your engine for race day.',
    about: [
      'HYROX is the world’s fitness race: 8 km of running, with a functional station after every kilometre, like rowing, sled work, burpee broad jumps and wall balls.',
      'Our HYROX class trains exactly that. You build running endurance, get strong on every station, and practise moving between them, so race day feels familiar.',
    ],
    work: ['Running endurance and pacing', 'Rowing, sled and wall-ball stations', 'Moving fast between running and stations', 'Race-day strategy and confidence'],
    forWho: 'Anyone with a HYROX race coming up, or who wants a big engine and a clear goal to train for. First race or tenth, the work scales to you.',
  },
  {
    slug: 'strength-conditioning', name: 'Strength & Conditioning', level: 'All levels', img: 'svc-strength-conditioning.jpg',
    tagline: 'Strength and cardio together, to build muscle and fitness.',
    about: [
      'A high-energy class that pairs a strength block with a conditioning block. First you lift with focus, then you push your heart rate.',
      'You get stronger and fitter in the same hour, with a coach making sure every rep is safe and every weight is right for you.',
    ],
    work: ['Strength with barbells, dumbbells and kettlebells', 'Building muscle', 'Conditioning that burns calories', 'Overall fitness'],
    forWho: 'Members who want to build muscle and keep their fitness high, without needing advanced lifting skills.',
  },
  {
    slug: 'gymnastics', name: 'Gymnastics', level: 'Skill class', img: 'svc-gymnastics.jpg',
    tagline: 'Pull-ups, handstands and bodyweight skills, with proper technique.',
    about: [
      'Gymnastics is where you finally get the skill you keep waiting for: your first pull-up, a strict handstand, handstand walks, toes-to-bar and more.',
      'Every skill is broken into steps. A coach gives you the drills for your level, so you progress safely and actually see results.',
    ],
    work: ['Pull-ups and toes-to-bar', 'Handstands and handstand walks', 'Body control and core strength', 'Shoulder strength and stability'],
    forWho: 'Anyone who wants to master their bodyweight, from first pull-up to advanced skills. Great alongside Box and Bootcamp.',
  },
  {
    slug: 'core-abs', name: 'Core & Abs', level: 'All levels', img: 'svc-core-abs.jpg',
    tagline: 'A stronger core, better stability, sculpted abs.',
    about: [
      'A focused class for your midsection. A strong core protects your back, makes every lift safer and helps you move better in every other class.',
      'Your coach mixes stability work, controlled strength moves and burners, so you feel it every session.',
    ],
    work: ['Core stability', 'Abs and obliques', 'Lower-back strength', 'Posture and balance'],
    forWho: 'Everyone. It adds to any training week and suits every fitness level.',
  },
  {
    slug: 'mobility', name: 'Mobility', level: 'All levels', img: 'svc-mobility.jpg',
    tagline: 'Flexibility and joint mobility, so you move pain-free.',
    about: [
      'Mobility is the class your body is asking for. You work on flexibility and joint range, so you squat deeper, lift better and feel looser day to day.',
      'It is slower and calmer than our other classes, guided by a coach, and it helps reduce the risk of injury.',
    ],
    work: ['Hips, shoulders and ankles', 'Flexibility and range of motion', 'Recovery after hard training', 'Moving without pain'],
    forWho: 'Anyone who feels tight, sits a lot, or trains hard and wants to recover well and stay injury-free.',
  },
  {
    slug: 'personal-training', name: 'Personal Training', level: 'One-on-one', img: 'svc-personal-training.jpg', pt: true,
    tagline: 'One-on-one coaching built around your goals.',
    about: [
      'Personal Training is you and a Carbon coach. Your program, technique work and pace are built for you, around your goals and your schedule.',
      'Whether you want to lose weight, build strength, recover from a break or prepare for an event, your coach plans every session and tracks your progress.',
    ],
    work: ['A program built only for you', 'Technique and form, rep by rep', 'Clear goals and progress checks', 'Training at your pace'],
    forWho: 'Anyone who wants full attention from a coach, faster results, or a private start before joining classes.',
  },
];

const COACHING = {
  slug: 'online-coaching', name: 'Online Coaching', level: 'Carbon Coaching', img: 'coach-online.jpg', pos: 'center 22%', coaching: true,
  tagline: 'Your coach. Anywhere. A plan built for you, with a Carbon coach checking in.',
  about: [
    'Can’t make it to the gym? With Online Coaching, a Carbon coach builds your training plan around your goals, your schedule and the equipment you have, at home, at another gym or while you travel.',
    'Your plan lives on your phone, with a demo for every movement. You log your weights and scores, and your coach follows your progress, adjusts the plan and keeps you on track.',
  ],
  work: ['A personal plan for your goal', 'Built for your equipment and schedule', 'A demo video for every movement', 'Coach check-ins and plan updates'],
  forWho: 'Anyone training outside Carbon who still wants real coaching: busy schedules, people abroad, or members who travel. CrossFit, HYROX, strength or building muscle.',
};

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const APPLE = '<svg viewBox="0 0 814 1000" fill="#fff"><path d="M788 340c-6 4-108 62-108 190 0 148 130 200 134 202-1 3-21 72-69 142-43 62-88 124-156 124s-86-40-164-40c-77 0-104 41-166 41s-106-57-156-127C45 790 0 668 0 552c0-186 121-285 240-285 63 0 116 42 156 42 38 0 97-44 169-44 27 0 126 2 192 75zM554 167c30-35 51-85 51-134 0-7-1-14-2-19-49 2-107 32-142 73-27 31-53 81-53 131 0 8 1 15 2 18 3 1 9 1 14 1 44 0 99-29 130-70z"/></svg>';
const PLAY = '<svg viewBox="0 0 52 56"><path d="M4 3 L30 28 L4 53 Z" fill="#00d4ff"/><path d="M4 3 L40 22 L30 28 Z" fill="#00f076"/><path d="M4 53 L40 34 L30 28 Z" fill="#ff3a44"/><path d="M40 22 L50 28 L40 34 L30 28 Z" fill="#ffd400"/></svg>';

function steps(s) {
  if (s.coaching) return [
    ['Send us a DM', 'Message “COACH” on Instagram.'],
    ['Tell us about you', 'Your goal, your schedule and the equipment you have.'],
    ['Start training', 'Get your plan and your coach. Log your sessions and we adjust as you go.'],
  ];
  if (s.pt) return [
    ['Send us a DM', 'Message “PT” on Instagram and tell us your goal.'],
    ['Meet your coach', 'We match you with a coach and set your first session.'],
    ['Train', 'Book and manage your sessions in the Carbon Egypt app.'],
  ];
  return [
    ['Get the app', 'Download Carbon Egypt on iPhone or Android and create your account.'],
    [`Book ${s.name}`, 'Pick a class on the 2-week schedule. New? Book a Drop In.'],
    ['Show up', 'Come 10 minutes early. Bring water and a towel. Your coach does the rest.'],
  ];
}

function ctas(s, where) {
  const dmWord = s.coaching ? 'COACH' : s.pt ? 'PT' : null;
  if (dmWord) {
    return `<a class="btn red" href="${DM}">DM us “${dmWord}”</a>` +
      (where === 'hero' ? `<a class="btn line" href="#how">How it works</a>` : '');
  }
  return `<a class="btn red" href="#book">Book a class</a><a class="btn line" href="${DM}">Ask a coach</a>`;
}

function others(s) {
  const all = [...CLASSES, COACHING].filter((c) => c.slug !== s.slug);
  return all.map((c) => `<a class="mini" href="${url(c)}"><img src="/assets/${c.img}" alt="" loading="lazy"><span>${esc(c.name)}</span></a>`).join('\n      ');
}

const url = (c) => (c.coaching ? '/online-coaching' : `/classes/${c.slug}`);

function page(s) {
  const st = steps(s);
  const bookBlock = (s.coaching || s.pt) ? `
    <div class="cta-row">
      <a class="btn red big" href="${DM}">DM us “${s.coaching ? 'COACH' : 'PT'}” on Instagram</a>
    </div>
    <p class="small">Prefer WhatsApp? <a href="https://chat.whatsapp.com/LD9S0iYVzPDG93qccxw4QD">Join our community</a>.</p>` : `
    <div class="stores">
      <a class="store" id="ios" href="${IOS}">${APPLE}<div><small>Download on the</small><b>App Store</b></div></a>
      <a class="store" id="android" href="${ANDROID}">${PLAY}<div><small>Get it on</small><b>Google Play</b></div></a>
    </div>
    <p class="small">Questions first? <a href="${DM}">Send us a DM on Instagram</a> and a coach will help you choose.</p>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${esc(s.name)} · Carbon Egypt</title>
  <meta name="description" content="${esc(s.tagline)} ${s.coaching ? 'Online coaching by Carbon Egypt.' : 'At Carbon, Sheraton, Heliopolis.'}">
  <meta property="og:title" content="${esc(s.name)} · Carbon Egypt">
  <meta property="og:description" content="${esc(s.tagline)}">
  <meta property="og:image" content="https://carbonegypt.com/assets/${s.img}">
  <meta name="theme-color" content="#000000">
  <link rel="icon" href="/assets/icon.png">
  <link rel="apple-touch-icon" href="/assets/icon.png">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Anton&family=Inter:wght@400;500;700;800&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="/assets/service.css">
</head>
<body>

<nav id="nav" class="solid">
  <div class="wrap">
    <a class="logo" href="/" aria-label="Carbon home"><img src="/assets/carbon-wordmark-white.png" alt="Carbon"></a>
    <ul>
      <li><a href="/#classes">Classes</a></li>
      <li><a href="/#start">First class</a></li>
      <li><a href="/online-coaching">Online Coaching</a></li>
      <li><a href="/#visit">Visit</a></li>
      <li><a class="btn red" href="/#app">Get the app</a></li>
    </ul>
  </div>
</nav>

<header class="hero">
  <div class="copy">
    <a class="back" href="/#${s.coaching ? 'coaching' : 'classes'}">← ${s.coaching ? 'Home' : 'All classes'}</a>
    <span class="label">${esc(s.level)}</span>
    <h1 class="head">${esc(s.name)}</h1>
    <p>${esc(s.tagline)}</p>
    <div class="ctas">${ctas(s, 'hero')}</div>
  </div>
  <div class="pic"><img src="/assets/${s.img}" alt="${esc(s.name)} at Carbon"${s.pos ? ` style="object-position:${s.pos}"` : ''}></div>
</header>

<section class="about">
  <div class="wrap grid">
    <div class="reveal">
      <span class="label">${s.coaching ? 'How it works' : 'The class'}</span>
      <h2 class="head">What is<br><em>${esc(s.name)}?</em></h2>
    </div>
    <div class="reveal text">
      ${s.about.map((p) => `<p>${esc(p)}</p>`).join('\n      ')}
    </div>
  </div>
</section>

<section class="work">
  <div class="wrap">
    <div class="reveal"><span class="label">What you'll work on</span></div>
    <div class="tiles">
      ${s.work.map((w, i) => `<div class="tile reveal"><b>0${i + 1}</b><span>${esc(w)}</span></div>`).join('\n      ')}
    </div>
    <div class="who reveal">
      <h3>Who it's for</h3>
      <p>${esc(s.forWho)}</p>
    </div>
  </div>
</section>

<section class="book" id="${s.coaching || s.pt ? 'how' : 'book'}">
  <div class="wrap">
    <div class="reveal">
      <span class="label">${s.coaching || s.pt ? 'Get started' : 'Book your spot'}</span>
      <h2 class="head">${s.coaching ? 'Start with<br>a <em>message.</em>' : s.pt ? 'Train<br><em>one-on-one.</em>' : `Book your<br>first <em>class.</em>`}</h2>
    </div>
    <div class="steps">
      ${st.map((x, i) => `<div class="step reveal"><div class="n">0${i + 1}</div><h3>${esc(x[0])}</h3><p>${esc(x[1])}</p></div>`).join('\n      ')}
    </div>
    ${bookBlock}
  </div>
</section>

<section class="more">
  <div class="wrap">
    <div class="reveal"><span class="label">Explore</span><h2 class="head">More at <em>Carbon.</em></h2></div>
    <div class="minis">
      ${others(s)}
    </div>
  </div>
</section>

<footer>
  <div class="wrap">
    <a href="/"><img src="/assets/carbon-wordmark-white.png" alt="Carbon"></a>
    <div>© <span id="y">2026</span> Carbon Egypt<a href="https://www.instagram.com/carbon.egypt/">Instagram</a><a href="/#app">Get the app</a></div>
  </div>
</footer>

<script src="/assets/service.js"></script>
</body>
</html>
`;
}

fs.mkdirSync(path.join(WEB, 'classes'), { recursive: true });
for (const c of CLASSES) fs.writeFileSync(path.join(WEB, 'classes', `${c.slug}.html`), page(c));
fs.writeFileSync(path.join(WEB, 'online-coaching.html'), page(COACHING));
console.log('Built', CLASSES.length + 1, 'pages');
