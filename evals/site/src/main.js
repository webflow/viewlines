// The site as it is: every picture's src in its markup or set at once, the hero drawn again by a
// WebGL ripple from a fetch() of its file, and links that swap the page in place.
import { startRipple } from './ripple.js';
import { startRouter } from './router.js';

const PICTURES = { work: 24, journal: 18 };

export function fillPage(main) {
	const page = main.dataset.page;
	const grid = main.querySelector('.grid');
	if (!grid || grid.childElementCount) return;
	for (let i = 1; i <= PICTURES[page]; i++) {
		const figure = document.createElement('figure');
		const img = document.createElement('img');
		img.src = `/images/${page}-${i}.png`;
		img.width = 640;
		img.height = 427;
		img.alt = `${page === 'work' ? 'Project' : 'Entry'} ${i}`;
		img.loading = 'lazy';
		figure.append(img);
		grid.append(figure);
		if (page === 'work') figure.addEventListener('click', () => openProject(main, i));
	}
	const hero = main.querySelector('.hero__image');
	if (hero) startRipple(main.querySelector('.hero__ripple'), hero);
}

function openProject(main, i) {
	const dialog = main.querySelector('.project');
	const images = dialog.querySelector('.project__images');
	images.replaceChildren();
	for (let n = 1; n <= 4; n++) {
		const img = document.createElement('img');
		img.src = `/images/project-${i}-${n}.png`;
		img.width = 640;
		img.height = 427;
		img.alt = `Project ${i}, picture ${n}`;
		images.append(img);
	}
	dialog.querySelector('.project__close').onclick = () => dialog.close();
	dialog.showModal();
}

fillPage(document.querySelector('main'));
startRouter(fillPage);
