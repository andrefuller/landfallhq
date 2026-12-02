import type {
	BaseChoices,
	TailoredResume,
	TailorResponse,
	VersionSummary,
	VersionView,
} from '../../../shared/resume';

/**
 * A tailored resume for Acme, as the server returns it (buildReview over a two-role base).
 * Test data. It holds one of each state: moved, reworded, a pending LinkedIn swap, a blocked
 * rewording ("Kubernetes") and two dropped bullets (one from the top of its role).
 */
const content: TailoredResume = {
	headline: 'Senior Frontend Engineer',
	summary: {
		text: 'Frontend engineer with 8 years building patient-facing health products.',
		factIds: [301],
	},
	roles: [
		{
			roleFactId: 101,
			bullets: [
				{
					factId: 112,
					text: 'Built a design system used by 4 product teams',
					replaces: null,
					swap: null,
				},
				{
					factId: 111,
					text: 'Led the redesign of the patient intake flow, cutting drop-off 18%',
					replaces: null,
					swap: null,
				},
				{
					factId: 115,
					text: 'Mapped care-navigation journeys with clinicians',
					replaces: 113,
					swap: 'pending',
				},
				{
					factId: 114,
					text: 'Cut checkout drop-off 30% using React and Kubernetes',
					replaces: null,
					swap: null,
				},
			],
		},
		{
			roleFactId: 201,
			bullets: [
				{ factId: 211, text: 'Rebuilt the dashboard in React', replaces: null, swap: null },
			],
		},
	],
	skillGroups: [{ label: 'Frontend', skillIds: [401, 402] }],
};

/** The base resume's headline options and summary (the summary fact is #300). */
export const CHOICES: BaseChoices = {
	headlineOptions: ['Senior Frontend Engineer', 'Frontend Engineer'],
	baseSummary: { factId: 300, text: 'Frontend engineer with 8 years building health products.' },
};

export const ACME_VERSION: VersionView = {
	id: 31,
	kind: 'resume',
	n: 3,
	cause: 'ai',
	restoredFrom: null,
	createdAt: Date.UTC(2026, 10, 9, 15, 0),
	approvedAt: null,
	hasPdf: false,
	pdfSource: null,
	profileChanged: false,
	...CHOICES,
	content,
	review: {
		headline: { text: 'Senior Frontend Engineer', allowed: true },
		summary: {
			text: content.summary?.text ?? '',
			baseText: 'Frontend engineer with 8 years building health products.',
			issues: [],
		},
		roles: [
			{
				roleFactId: 101,
				company: 'Northwind Health',
				title: 'Senior Frontend Engineer',
				period: '2021–Present',
				optional: false,
				shown: true,
				bullets: [
					{
						path: 'roles.0.bullets.0',
						factId: 112,
						text: 'Built a design system used by 4 product teams',
						baseText: 'Built a design system used by 4 product teams',
						basePos: 2,
						pos: 1,
						states: ['moved'],
						swap: null,
						replacesText: null,
						source: 'resume_pdf',
						issues: [],
					},
					{
						path: 'roles.0.bullets.1',
						factId: 111,
						text: 'Led the redesign of the patient intake flow, cutting drop-off 18%',
						baseText: 'Led the redesign of the onboarding flow, cutting drop-off 18%',
						basePos: 1,
						pos: 2,
						states: ['reworded'],
						swap: null,
						replacesText: null,
						source: 'resume_pdf',
						issues: [],
					},
					{
						path: 'roles.0.bullets.2',
						factId: 115,
						text: 'Mapped care-navigation journeys with clinicians',
						baseText: null,
						basePos: null,
						pos: 3,
						states: ['swap_in'],
						swap: 'pending',
						replacesText: 'Ran weekly usability sessions',
						source: 'linkedin_export',
						issues: [],
					},
					{
						path: 'roles.0.bullets.3',
						factId: 114,
						text: 'Cut checkout drop-off 30% using React and Kubernetes',
						baseText: 'Cut checkout drop-off 30% using React',
						basePos: 4,
						pos: 4,
						states: ['reworded'],
						swap: null,
						replacesText: null,
						source: 'resume_pdf',
						issues: [{ kind: 'unknown_term', term: 'Kubernetes' }],
					},
				],
			},
			{
				roleFactId: 201,
				company: 'Brightline',
				title: 'Frontend Engineer',
				period: '2018–2021',
				optional: false,
				shown: true,
				bullets: [
					{
						path: 'roles.1.bullets.0',
						factId: 211,
						text: 'Rebuilt the dashboard in React',
						baseText: 'Rebuilt the dashboard in React',
						basePos: 2,
						pos: 1,
						states: ['moved'],
						swap: null,
						replacesText: null,
						source: 'resume_pdf',
						issues: [],
					},
					{
						path: 'roles.1.dropped.213',
						factId: 213,
						text: 'Ran the frontend guild',
						baseText: 'Ran the frontend guild',
						basePos: 1,
						pos: null,
						states: ['dropped'],
						swap: null,
						replacesText: null,
						source: 'resume_pdf',
						issues: [],
					},
					{
						path: 'roles.1.dropped.212',
						factId: 212,
						text: 'Shipped the billing settings page',
						baseText: 'Shipped the billing settings page',
						basePos: 3,
						pos: null,
						states: ['dropped'],
						swap: null,
						replacesText: null,
						source: 'resume_pdf',
						issues: [],
					},
				],
			},
		],
		skillGroups: [
			{
				label: 'Frontend',
				skills: [
					{ factId: 401, text: 'React', dropped: false },
					{ factId: 402, text: 'TypeScript', dropped: false },
					{ factId: 403, text: 'jQuery', dropped: true },
				],
			},
		],
		projects: [],
		blocking: 2,
	},
};

const summary = ({
	content: _c,
	review: _r,
	pdfSource: _p,
	headlineOptions: _h,
	baseSummary: _b,
	...s
}: VersionView): VersionSummary => s;

const ACME_VERSIONS: VersionSummary[] = [
	summary(ACME_VERSION),
	{
		...summary(ACME_VERSION),
		id: 30,
		n: 2,
		cause: 'edit',
		createdAt: Date.UTC(2026, 10, 8, 18, 0),
	},
	{
		...summary(ACME_VERSION),
		id: 29,
		n: 1,
		cause: 'ai',
		createdAt: Date.UTC(2026, 10, 8, 17, 0),
		approvedAt: Date.UTC(2026, 10, 8, 17, 30),
	},
];

export const ACME_RESPONSE: TailorResponse = {
	...CHOICES,
	generating: false,
	error: null,
	noBase: false,
	latest: ACME_VERSION,
	versions: ACME_VERSIONS,
	docColor: { company: 'Acme', color: null, on: false },
};
