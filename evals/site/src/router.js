// Links within the site swap the <main> in place, with a short fade, instead of loading a page.
export function startRouter(fillPage) {
	document.addEventListener('click', async (event) => {
		const link = event.target.closest('a');
		if (!link || link.origin !== location.origin || event.metaKey || event.ctrlKey) return;
		event.preventDefault();
		const response = await fetch(link.href);
		const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
		const next = doc.querySelector('main');
		const current = document.querySelector('main');
		current.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 250, fill: 'forwards' });
		await new Promise((resolve) => setTimeout(resolve, 250));
		document.title = doc.title;
		history.pushState(null, '', link.href);
		current.replaceWith(next);
		window.scrollTo(0, 0);
		fillPage(next);
		next.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250 });
	});
}
