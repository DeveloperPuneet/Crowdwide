// Structured data shared by the public pages. The FAQ shown on the landing page and the FAQ in its
// JSON-LD come from the same list, so search engines only ever see questions people can read on the page.
const siteUrl = () => String(process.env.APP_URL || 'http://localhost:3000').replace(/\/$/, '');

const HOME_FAQ = [
  { q: 'What is Crowdwide?', a: 'Crowdwide is a social network built for discovery. You publish posts, articles and polls, join communities around your interests, and meet people who care about what you share. New voices are shown to new people instead of only the already-popular.' },
  { q: 'Is Crowdwide free to join?', a: 'Yes. Creating an account is free. You only need a name, an email address and a password, then you confirm your email with a 6-digit code.' },
  { q: 'How do I join?', a: 'Choose "Create your account", fill in the short form and enter the code we email you. You can also continue with Google or GitHub when those options are shown. After that you pick a few interests and Crowdwide suggests people and communities.' },
  { q: 'What can I share?', a: 'Short posts, longer articles, polls, images, video and GIFs. You can post in the open or inside a community, and add hashtags so the right people find it.' },
  { q: 'Can I create my own community?', a: 'Yes. Any member can start a public or private community, set its rules, invite people and run quests and discussions inside it.' },
  { q: 'How is my data handled?', a: 'We collect only what the service needs, we never sell personal data, and you can edit or delete your account at any time. Read the Privacy Policy and Terms for the full details.' }
];

function organizationSchema() {
  return {
    '@type': 'Organization',
    '@id': `${siteUrl()}/#organization`,
    name: 'Crowdwide',
    url: siteUrl(),
    logo: `${siteUrl()}/images/Crowdwide_logo_512.png`
  };
}

function websiteSchema() {
  return {
    '@type': 'WebSite',
    '@id': `${siteUrl()}/#website`,
    name: 'Crowdwide',
    url: siteUrl(),
    description: 'A social network for real discovery, thoughtful communities and meaningful conversations.',
    inLanguage: 'en',
    publisher: { '@id': `${siteUrl()}/#organization` },
    potentialAction: { '@type': 'SearchAction', target: `${siteUrl()}/search?q={search_term_string}`, 'query-input': 'required name=search_term_string' }
  };
}

function faqSchema(items = HOME_FAQ) {
  return { '@type': 'FAQPage', mainEntity: items.map((item) => ({ '@type': 'Question', name: item.q, acceptedAnswer: { '@type': 'Answer', text: item.a } })) };
}

function homeStructuredData() {
  return { '@context': 'https://schema.org', '@graph': [organizationSchema(), websiteSchema(), faqSchema()] };
}

function registerStructuredData() {
  return {
    '@context': 'https://schema.org',
    '@graph': [
      organizationSchema(),
      { '@type': 'WebPage', '@id': `${siteUrl()}/auth/register#page`, url: `${siteUrl()}/auth/register`, name: 'Create your free Crowdwide account', isPartOf: { '@id': `${siteUrl()}/#website` }, description: 'Join Crowdwide for free to publish, join communities and meet people who share your interests.' },
      { '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Crowdwide', item: siteUrl() }, { '@type': 'ListItem', position: 2, name: 'Create account', item: `${siteUrl()}/auth/register` }] }
    ]
  };
}

module.exports = { siteUrl, HOME_FAQ, homeStructuredData, registerStructuredData, organizationSchema, websiteSchema, faqSchema };
