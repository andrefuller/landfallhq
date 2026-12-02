import {
	ChartColumn,
	ClipboardCheck,
	House,
	type LucideIcon,
	Rows3,
	Scale,
	Settings,
	Sparkles,
	UserRound,
	Users,
} from 'lucide-react';

export type NavItem = { label: string; to: string; icon: LucideIcon };

const item = (label: string, to: string, icon: LucideIcon): NavItem => ({ label, to, icon });

export const NAV = {
	today: item('Today', '/', House),
	review: item('Review', '/review', Sparkles),
	pipeline: item('Pipeline', '/pipeline', Rows3),
	contacts: item('Contacts', '/contacts', Users),
	dol: item('DOL', '/dol', ClipboardCheck),
	offers: item('Offers', '/offers', Scale),
	analytics: item('Analytics', '/analytics', ChartColumn),
	profile: item('Profile', '/profile', UserRound),
	settings: item('Settings', '/settings', Settings),
};

export const SIDEBAR_BOTTOM = [NAV.profile, NAV.settings];
export const TABS_LEFT = [NAV.today, NAV.review];

/** The nav lists: with DOL off the DOL item goes, Contacts takes its tab, and More loses Contacts. */
export function navFor(dol: boolean) {
	const sidebarTop = [NAV.today, NAV.review, NAV.pipeline, NAV.contacts];
	if (dol) sidebarTop.push(NAV.dol);
	sidebarTop.push(NAV.offers, NAV.analytics);
	return {
		sidebarTop,
		tabsRight: dol ? [NAV.pipeline, NAV.dol] : [NAV.pipeline, NAV.contacts],
		more: [...(dol ? [NAV.contacts] : []), NAV.offers, NAV.analytics, NAV.profile, NAV.settings],
	};
}
