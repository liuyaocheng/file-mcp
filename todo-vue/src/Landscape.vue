<script setup>
// Fixed seeds keep the shoreline identical on every render.
function forest(start, end, base, height, seed) {
  let state = seed
  const rand = () => (state = (state * 16807) % 2147483647) / 2147483647
  const trees = []
  for (let x = start; x < end; x += 1.8 + rand() * 4) {
    const t = (x - start) / (end - start)
    const y = base(t)
    const h = height(t) * (.24 + rand() * .8)
    trees.push('M' + x.toFixed(1) + ',' + y.toFixed(1) + 'l' + (-h*.18).toFixed(1) + ',0 ' + (h*.18).toFixed(1) + ',' + (-h).toFixed(1) + ' ' + (h*.18).toFixed(1) + ',' + h.toFixed(1) + 'Z')
  }
  return trees.join('')
}
const distant = forest(813, 1110, t=>124-50*t+5*Math.sin(14*t), t=>7+t*15, 80)
const island = forest(388, 642, t=>130-14*Math.sin(t*3.14), t=>3+18*Math.sin(t*3.14), 321)
const near = forest(896, 1110, t=>159-54*t+4*Math.sin(t*10), t=>7+t*39, 8)
const pines = [[933,149,24],[951,146,36],[961,148,25],[973,144,48],[985,142,33],[1003,143,72],[1019,139,45],[1034,145,89],[1050,128,58],[1070,132,103],[1089,118,65],[1101,125,84]]
</script>

<template>
  <svg class="landscape" aria-hidden="true" viewBox="0 0 1100 180" preserveAspectRatio="none">
    <defs>
      <linearGradient id="sky" x2="0.2" y2="1"><stop stop-color="#a2dcd7"/><stop offset=".67" stop-color="#f1f8dd"/></linearGradient>
      <linearGradient id="lake" x2="0.06" y2="1"><stop stop-color="#d2f1e3"/><stop offset="1" stop-color="#63c2bf"/></linearGradient>
      <linearGradient id="haze"><stop stop-color="#e1f5ed"/><stop offset=".22" stop-color="#e1f5ed" stop-opacity=".97"/><stop offset=".46" stop-color="#e1f5ed" stop-opacity=".46"/><stop offset=".65" stop-color="#e1f5ed" stop-opacity="0"/></linearGradient>
      <radialGradient id="glow"><stop stop-color="#fff2a5"/><stop offset="1" stop-color="#fff5bb" stop-opacity="0"/></radialGradient>
      <path id="pine" d="M0 0V-95M0-100l-4 19 2-1-6 13 5-2-7 15 6-2-9 16 7-2-10 16 9-2-11 15 10-2-12 12 19-3 1 11 1-11 18 3-12-13 10 3L6-31l9 3-11-17 9 3-10-17 7 3-8-17 6 4-6-13 2 1Z"/>
      <filter id="paper"><feTurbulence type="fractalNoise" baseFrequency=".58" numOctaves="3" stitchTiles="stitch"/></filter>
    </defs>
    <path fill="url(#sky)" d="M0 0H1100V180H0Z"/>
    <circle fill="url(#glow)" cx="740" cy="81" r="131"/>
    <circle fill="#fffde6" cx="740" cy="77" r="39"/>
    <path fill="#fff" opacity=".55" d="M435 39q43-2 51-6t33-2q22-13 46-1t56 8ZM807 58q28-4 52-6 11-8 33-3t58 8ZM625 69q27-8 58-4l44 5Z"/>
    <path fill="#b2dcce" d="M257 88L453 72 537 85 592 62 609 65 636 78 661 75 719 94 751 96 827 59 844 61 875 50 937 76 1100 41V134H257Z"/>
    <path fill="#8ac8bc" d="M243 90L383 56 432 65 488 55 509 59 554 82 589 87 616 85 652 101 700 106 762 103 840 87 887 68 907 71 940 51 968 55 1032 36 1100 54V129H243Z"/>
    <path fill="#63b3aa" d="M270 72Q345 40 406 80L467 77 520 92 562 93 606 105 641 115 691 122 799 117 845 99 888 93 925 80 952 84 991 62 1022 66 1100 27V132H270Z"/>
    <path fill="url(#lake)" d="M0 119H1100V180H0Z"/>
    <path fill="#459f94" d="M811 124l56-16 35 1 54-17 49-7 58-16 52 4v57l-235-3Z"/>
    <path :d="distant" fill="#459f94"/>
    <path fill="#228b80" d="M208 88Q411 90 502 114L547 116 648 131H200Z"/>
    <path :d="island" fill="#228b80"/>
    <g fill="#fffddc" opacity=".85">
      <path d="M657 120H812L742 122ZM690 125H786L752 127H725ZM705 130H775L751 132ZM718 136H756L741 138ZM710 142H777L716 144ZM725 149H754L729 150ZM728 157H750L743 159ZM704 170H751L730 172Z"/>
    </g>
    <g stroke="#eafff4" stroke-linecap="round" opacity=".7">
      <path d="M482 137h111m15 1h48m93 21h49m6-25h15m5 0h91m-375 21h48m19 10h56m-12-14h38m-10-21h17m103 37h65m-10-19h23m-377 21h116"/>
    </g>
    <path fill="#279488" d="M896 159Q972 137 1002 127T1100 99V180H916Z"/>
    <path :d="near" fill="#279488"/>
    <g fill="#126c66"><use v-for="[x,y,h] in pines" :key="x" href="#pine" :transform="'translate('+x+','+y+') scale('+h/100+')'"/></g>
    <path fill="#126c66" d="M840 167l82-15 28-12 22 1 37-14 40 1 51-23v75H864Z"/>
    <path fill="#0e5859" d="M882 180l78-13 22-9 48-4 70-25v51Z"/>
    <path fill="#207e74" d="M140 125l182-31 61 14 49 25 63 16 62 12 43 19H140Z"/>
    <g transform="translate(791 141)">
      <path fill="#176566" opacity=".32" d="M-20 3h50L0 6l18 3-28 1 20 3-13 1Z"/>
      <path fill="#fffedc" opacity=".64" d="M-1 6l-15 1 7 2-3 2 10 5ZM4 6l9 2-10 7Z"/>
      <path stroke="#325c58" stroke-width="1.5" d="M0-51V0"/>
      <path fill="#ed7847" d="M0-51l-14 3 14 3"/>
      <path fill="#fffef2" d="M-2-44Q-12-18-23-7L-2-8ZM3-37L18-8H3Z"/>
      <path fill="#ffb873" d="M-2-44Q-7-20-23-7Q-11-23-2-44"/>
      <path fill="#284f53" d="M-25-5H23L15 1H-16Z"/>
      <path stroke="#fff" d="M-35 1H28"/>
    </g>
    <g fill="none" stroke="#377a72" stroke-width="1.8" stroke-linecap="round"><path d="M606 41q6-1 10 5 2-6 10-8M641 26q5 0 8 4 2-5 8-6M651 46q4 0 7 3 1-4 6-5M562 53q4 0 6 3 2-4 6-4"/></g>
    <path fill="url(#haze)" d="M0 0H1100V180H0Z"/>
    <path filter="url(#paper)" opacity=".075" d="M0 0H1100V180H0Z"/>
  </svg>
</template>
