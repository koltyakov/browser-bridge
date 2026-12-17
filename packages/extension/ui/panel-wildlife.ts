export type Sighting = 'fish' | 'shark' | 'nessie';

function jump(fish: Element, water: Element): Animation[] {
  const animations = [
    fish.animate(
      [
        { transform: 'translate(-13px, 7px) rotate(-60deg)', opacity: 1 },
        { transform: 'translate(-7px, -8px) rotate(-42deg)' },
        { transform: 'translate(0, -12px) rotate(0deg)' },
        { transform: 'translate(7px, -8px) rotate(42deg)' },
        { transform: 'translate(13px, 7px) rotate(60deg)', opacity: 1 },
      ],
      700
    ),
  ];
  water.querySelectorAll('.splash').forEach((splash, index) => {
    const delay = index === 0 ? 70 : 575;
    animations.push(
      splash.querySelector('path')!.animate(
        [
          { transform: 'scale(.1)', opacity: 0 },
          { transform: 'scale(.8)', opacity: 1, offset: 0.4 },
          { transform: 'translateY(5px) scale(1.3, .5)', opacity: 0 },
        ],
        { delay, duration: 450 }
      ),
      splash.querySelector('ellipse')!.animate(
        [
          { transform: 'scale(.2)', opacity: 1 },
          { transform: 'scale(1.2)', opacity: 0 },
        ],
        { delay, duration: 850, easing: 'ease-out' }
      )
    );
  });
  return animations;
}

function swim(animal: Element, nessie: boolean): Animation[] {
  const duration = nessie ? 6500 : 4200;
  const distance = nessie ? 22 : 44;
  const submerged = `translateY(${nessie ? 22 : 18}px)`;
  const rise = nessie ? 'rotate(-5deg)' : 'translateY(0)';
  const animations = [
    animal.animate(
      [
        { transform: `translateX(-${distance}px)`, opacity: 0 },
        { opacity: 0.95, offset: 0.12 },
        { opacity: 0.95, offset: 0.88 },
        { transform: `translateX(${distance}px)`, opacity: 0 },
      ],
      duration
    ),
    animal.querySelector('.swimmer')!.animate(
      [submerged, rise, 'translateY(3px)', 'translateY(0)', submerged].map((transform) => ({
        transform,
        easing: 'ease-in-out',
      })),
      duration
    ),
  ];
  // The wave travels down Nessie's back, with the tail surfacing last.
  animal.querySelectorAll('.hump').forEach((hump, index) => {
    const delay = 750 + index * 450;
    animations.push(
      hump.animate(
        [7, 0, 2, 0, 7].map((y) => ({ transform: `translateY(${y}px)`, easing: 'ease-in-out' })),
        { delay, duration: duration - delay, fill: 'backwards' }
      )
    );
  });
  return animations;
}

export function createWildlife(sky: Element) {
  const water = sky.querySelector('.wildlife')!;
  let animations: Animation[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;

  function stop() {
    clearTimeout(timer);
    timer = undefined;
    for (const animation of animations) animation.cancel();
    animations = [];
  }

  function play(kind: Sighting) {
    stop();
    // The boat drifts between x=226 and 295. Only fish fit in the smaller left channel.
    const left = kind === 'fish' && Math.random() < 0.5;
    const direction = Math.random() < 0.5 ? -1 : 1;
    // Keep Nessie's head against open water, clear of the right bridge tower.
    const x =
      kind === 'nessie'
        ? 368 - direction * 15 + Math.random() * 12
        : left
          ? 145 + Math.random() * 48
          : 365 + Math.random() * 47;
    const y = 136 + Math.random() * 10;
    water.setAttribute('transform', `translate(${x} ${y}) scale(${direction} 1)`);
    const animal = water.querySelector(`.${kind}`)!;
    animations = kind === 'fish' ? jump(animal, water) : swim(animal, kind === 'nessie');
  }

  function setAutomatic(enabled: boolean) {
    if (!enabled) return stop();
    if (timer !== undefined) return;
    const delay = 9000 + Math.random() * 10000;
    timer = setTimeout(() => {
      const roll = Math.random();
      play(roll < 0.01 ? 'nessie' : roll < 0.1 ? 'shark' : 'fish');
      setAutomatic(true);
    }, delay);
  }

  return { play, setAutomatic };
}
