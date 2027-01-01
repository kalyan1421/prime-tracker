import { Link } from 'react-router-dom'
import { Section, TextField, TextAreaField, SelectField, CheckboxField } from '../components/Field'
import ImageUploader, { ImageFormatHint } from '../components/ImageUploader'
import RepeatableList from '../components/RepeatableList'
import { PLATFORM_KEYS } from '../../lib/platforms'
import { TIERS } from '../../lib/interiors'
import { resolveNext } from '../adminUtils'

// Shared hint for the *word* → italic accent-color convention used across
// headings, so admins get the same visual flourish as the original hardcoded copy.
const emphasisHint = 'Wrap a word in *asterisks* to render it italic in accent color, e.g. "We build the *landmarks* of Texas".'

// The carousel has its own tab (admin/FeaturedAdminPage.jsx) —
// visibility, dates, badges and rotating photos don't fit a content form.
function FeaturedEditor() {
  return (
    <Section title="Featured cards">
      <p className="text-sm text-gray-600">
        The featured carousel has its own section now — show or hide each card, schedule start and end dates, add a
        badge and choose its rotating photos — under{' '}
        <Link to="/website/featured" className="text-blue-600 underline underline-offset-4 hover:text-blue-700">
          Featured
        </Link>{' '}
        in the tabs above.
      </p>
    </Section>
  )
}

export const SECTIONS = [
  {
    key: 'hero',
    label: 'Hero',
    description: 'Homepage full-screen intro banner.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Copy">
          <TextField label="Eyebrow" value={value.eyebrow} onChange={(eyebrow) => onChange({ eyebrow })} />
          <TextAreaField label="Heading" rows={2} value={value.heading} onChange={(heading) => onChange({ heading })} />
          <p className="-mt-3 text-xs text-gray-500">{emphasisHint}</p>
          <TextAreaField label="Paragraph" value={value.paragraph} onChange={(paragraph) => onChange({ paragraph })} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Button label" value={value.ctaLabel} onChange={(ctaLabel) => onChange({ ctaLabel })} />
            <TextField label="Button link" value={value.ctaHref} onChange={(ctaHref) => onChange({ ctaHref })} />
          </div>
        </Section>
        <Section title="Slides" description="Full-bleed background photos that rotate on the homepage.">
          <RepeatableList
            items={value.slides}
            onChange={(slides) => onChange({ slides })}
            makeItem={() => ({ image: '', place: '', kind: '' })}
            addLabel="Add slide"
            renderItem={(item, set) => (
              <div className="flex flex-col gap-3">
                <ImageUploader value={item.image} onChange={(image) => set((it) => ({ ...it, image }))} folder="site/hero" />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField label="Place" value={item.place} onChange={(place) => set((it) => ({ ...it, place }))} />
                  <TextField label="Type" value={item.kind} onChange={(kind) => set((it) => ({ ...it, kind }))} />
                </div>
              </div>
            )}
          />
        </Section>
      </>
    ),
  },
  {
    key: 'marquee',
    label: 'Partner logos',
    description:
      'Every partner mark, shown as one wall on the homepage and the collaborate page. The grid sizes itself to how many there are — add or remove freely, the rows re-cut to suit.',
    Editor: ({ value, onChange }) => (
      <Section
        title="Logos"
        description="Each mark sits on a white panel, which is what lets logos with a white background baked into the file sit alongside ones with a transparent background."
      >
        <RepeatableList
          items={value.logos}
          onChange={(logos) => onChange({ logos })}
          makeItem={() => ({ image: '', alt: '', darkPanel: false })}
          addLabel="Add logo"
          renderItem={(item, set) => (
            <div className="flex flex-col gap-3">
              <ImageUploader value={item.image} onChange={(image) => set((it) => ({ ...it, image }))} folder="site/logos" />
              <TextField label="Alt text" value={item.alt} onChange={(alt) => set((it) => ({ ...it, alt }))} />
              <CheckboxField
                label="Light logo — put it on a dark panel"
                value={item.darkPanel}
                onChange={(darkPanel) => set((it) => ({ ...it, darkPanel }))}
                hint="For a mark drawn in white or a very pale colour, which would disappear on the white panel. Almost every logo is dark artwork and should leave this unticked. If the file also has a dark background baked into it rather than being transparent, ask the brand for a transparent version — otherwise its box may not match the panel exactly."
              />
            </div>
          )}
        />
      </Section>
    ),
  },
  // `about_home` no longer has an editor. Of its six fields the site read one
  // — `eyebrow`, the kicker over the homepage logo wall — while Heading,
  // Paragraph, Film and Stats drove components/About.jsx, which nothing
  // mounted after the homepage was rebuilt (removed 16 Nov 2026). A panel of five dead inputs around
  // one live one is worse than no panel: it invites edits that change nothing.
  //
  // The row itself is untouched, so the stored `eyebrow` still renders. To
  // change it, edit the `about_home` default in ContentContext.
  {
    key: 'properties_home',
    label: 'Properties (homepage teaser)',
    description: 'Heading above the homepage property teaser — properties shown there come from the Properties list.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Copy">
          <TextAreaField label="Heading" rows={2} value={value.heading} onChange={(heading) => onChange({ heading })} />
          <p className="-mt-3 text-xs text-gray-500">{emphasisHint}</p>
        </Section>
        <Section title="Card labels">
          <TextField label="Units chip label" value={value.unitsLabel} onChange={(unitsLabel) => onChange({ unitsLabel })} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label={'"View property" button'} value={value.viewLabel} onChange={(viewLabel) => onChange({ viewLabel })} />
            <TextField label={'"Download brochure" button'} value={value.brochureLabel} onChange={(brochureLabel) => onChange({ brochureLabel })} />
          </div>
        </Section>
      </>
    ),
  },
  {
    key: 'brochure_modal',
    label: 'Brochure request modal',
    description: 'The dialog that opens from a property card’s "Download brochure" button.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Form">
          <TextField label="Eyebrow" value={value.eyebrow} onChange={(eyebrow) => onChange({ eyebrow })} />
          <TextField label="Heading" value={value.heading} onChange={(heading) => onChange({ heading })} />
          <p className="-mt-3 text-xs text-gray-500">Use <code>{'{name}'}</code> where the property's name should appear, e.g. "Receive {'{name}'} by email".</p>
          <TextAreaField label="Paragraph" value={value.paragraph} onChange={(paragraph) => onChange({ paragraph })} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <TextField label="Name placeholder" value={value.namePlaceholder} onChange={(namePlaceholder) => onChange({ namePlaceholder })} />
            <TextField label="Email placeholder" value={value.emailPlaceholder} onChange={(emailPlaceholder) => onChange({ emailPlaceholder })} />
            <TextField label="Phone placeholder" value={value.phonePlaceholder} onChange={(phonePlaceholder) => onChange({ phonePlaceholder })} />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Submit button" value={value.submitLabel} onChange={(submitLabel) => onChange({ submitLabel })} />
            <TextField label="Submit button (sending)" value={value.sendingLabel} onChange={(sendingLabel) => onChange({ sendingLabel })} />
          </div>
          <TextAreaField label="Error message" rows={2} value={value.errorMessage} onChange={(errorMessage) => onChange({ errorMessage })} />
        </Section>
        <Section title="Success state">
          <TextField label="Heading" value={value.successHeading} onChange={(successHeading) => onChange({ successHeading })} />
          <TextAreaField label="Body" rows={2} value={value.successBody} onChange={(successBody) => onChange({ successBody })} />
          <p className="-mt-3 text-xs text-gray-500">Use <code>{'{name}'}</code> for the property's name here too.</p>
          <TextField label="Done button" value={value.doneLabel} onChange={(doneLabel) => onChange({ doneLabel })} />
        </Section>
        <Section title="Received state" description="Shown when the request was logged but no brochure was emailed — email not set up, no brochure on file, or the send failed.">
          <TextField label="Heading" value={value.receivedHeading} onChange={(receivedHeading) => onChange({ receivedHeading })} />
          <TextAreaField label="Body" rows={2} value={value.receivedBody} onChange={(receivedBody) => onChange({ receivedBody })} />
        </Section>
      </>
    ),
  },
  {
    key: 'featured_home',
    label: 'Featured properties (homepage carousel)',
    description: 'Properties lifted out of the list into a bordered panel. With more than one card the panel becomes a carousel. Remove every card to hide the panel.',
    Editor: FeaturedEditor,
  },
  {
    key: 'services_home',
    label: 'More ways to build (homepage strip)',
    description: 'The four photographic cards — interiors, collaborations, franchise, invest.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Copy">
          <TextField label="Eyebrow" value={value.eyebrow} onChange={(eyebrow) => onChange({ eyebrow })} />
          <TextAreaField label="Heading" rows={2} value={value.heading} onChange={(heading) => onChange({ heading })} />
          <p className="-mt-3 text-xs text-gray-500">{emphasisHint}</p>
          <TextAreaField label="Paragraph" rows={3} value={value.paragraph} onChange={(paragraph) => onChange({ paragraph })} />
        </Section>
        <Section title="Cards" description="A photograph and a name each. Cards with no photograph show the Prime mark until one is uploaded.">
          <RepeatableList
            items={value.items}
            onChange={(items) => onChange({ items })}
            makeItem={() => ({ title: '', image: '', href: '' })}
            addLabel="Add card"
            renderItem={(item, set) => (
              <div className="flex flex-col gap-3">
                <ImageUploader value={item.image} onChange={(image) => set((it) => ({ ...it, image }))} folder="site/services" />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField label="Title" value={item.title} onChange={(title) => set((it) => ({ ...it, title }))} />
                  <TextField label="Link" value={item.href} onChange={(href) => set((it) => ({ ...it, href }))} />
                </div>
                <p className="-mt-3 text-xs text-gray-500">Leave the link empty and the card is shown but not clickable.</p>
              </div>
            )}
          />
        </Section>
      </>
    ),
  },
  {
    key: 'academy',
    label: 'Property Academy',
    description: 'Plain-language real-estate terms, examples, and their dedicated YouTube videos.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Introduction">
          <TextAreaField label="Heading" rows={2} value={value.heading} onChange={(heading) => onChange({ heading })} />
          <TextAreaField label="Paragraph" rows={3} value={value.paragraph} onChange={(paragraph) => onChange({ paragraph })} />
          <TextField
            label="Homepage teaser link label"
            value={value.exploreLinkLabel}
            onChange={(exploreLinkLabel) => onChange({ exploreLinkLabel })}
          />
        </Section>
        <Section title="Terms" description="Use a short, unique URL slug. Related terms are comma-separated slugs, such as flex-space,parking-ratio.">
          <RepeatableList
            items={value.terms ?? []}
            onChange={(terms) => onChange({ terms })}
            makeItem={() => ({ slug: '', term: '', category: '', videoUrl: '', shortDefinition: '', explanation: '', example: '', whyItMatters: '', related: '' })}
            addLabel="Add term"
            renderItem={(item, set) => (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField label="Term" value={item.term} onChange={(term) => set((it) => ({ ...it, term }))} />
                  <TextField label="URL slug" value={item.slug} onChange={(slug) => set((it) => ({ ...it, slug }))} />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField label="Category" value={item.category} onChange={(category) => set((it) => ({ ...it, category }))} />
                  <TextField label="YouTube link" value={item.videoUrl} onChange={(videoUrl) => set((it) => ({ ...it, videoUrl }))} />
                </div>
                <TextAreaField label="Short definition" rows={2} value={item.shortDefinition} onChange={(shortDefinition) => set((it) => ({ ...it, shortDefinition }))} />
                <TextAreaField label="Full explanation" rows={5} value={item.explanation} onChange={(explanation) => set((it) => ({ ...it, explanation }))} />
                <TextAreaField label="Practical example" rows={3} value={item.example} onChange={(example) => set((it) => ({ ...it, example }))} />
                <TextAreaField label="Why it matters" rows={3} value={item.whyItMatters} onChange={(whyItMatters) => set((it) => ({ ...it, whyItMatters }))} />
                <TextField label="Related term slugs" value={item.related} onChange={(related) => set((it) => ({ ...it, related }))} />
              </div>
            )}
          />
        </Section>
      </>
    ),
  },  {
    key: 'units_home',
    label: 'Find your ideal space (homepage units)',
    description: 'The homepage unit finder. The units come from each property — edit them under Units in the tabs above.',
    Editor: ({ value, onChange }) => (
      <Section title="Copy">
        <TextField label="Eyebrow" value={value.eyebrow} onChange={(eyebrow) => onChange({ eyebrow })} />
        <TextField label="Heading" value={value.heading} onChange={(heading) => onChange({ heading })} hint={emphasisHint} />
        <TextAreaField label="Intro" rows={2} value={value.paragraph} onChange={(paragraph) => onChange({ paragraph })} />
      </Section>
    ),
  },
  {
    key: 'gallery',
    label: 'Explore our properties (homepage mosaic)',
    description: 'The four-photo mosaic — photos and names come from the Properties list, in their sort order.',
    Editor: ({ value, onChange }) => (
      <Section title="Copy">
        <TextAreaField label="Heading" rows={2} value={value.heading} onChange={(heading) => onChange({ heading })} />
        <p className="-mt-3 text-xs text-gray-500">{emphasisHint}</p>
        <TextAreaField label="Paragraph" rows={4} value={value.paragraph} onChange={(paragraph) => onChange({ paragraph })} />
        <TextField label="Button label" value={value.ctaLabel} onChange={(ctaLabel) => onChange({ ctaLabel })} />
        <p className="-mt-3 text-xs text-gray-500">The button always goes to the properties page.</p>
      </Section>
    ),
  },
  {
    key: 'testimonials',
    label: 'Testimonials',
    description: 'Client quotes on the homepage.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Copy">
          <TextField label="Eyebrow" value={value.eyebrow} onChange={(eyebrow) => onChange({ eyebrow })} />
          <TextField label="Heading" value={value.heading} onChange={(heading) => onChange({ heading })} />
          <TextAreaField label="Paragraph" value={value.paragraph} onChange={(paragraph) => onChange({ paragraph })} />
        </Section>
        <Section title="Quotes">
          <RepeatableList
            items={value.items}
            onChange={(items) => onChange({ items })}
            makeItem={() => ({ quote: '', name: '', role: '', avatar: '', rating: 5 })}
            addLabel="Add testimonial"
            renderItem={(item, set) => (
              <div className="flex flex-col gap-3">
                <TextAreaField label="Quote" value={item.quote} onChange={(quote) => set((it) => ({ ...it, quote }))} />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField label="Name" value={item.name} onChange={(name) => set((it) => ({ ...it, name }))} />
                  <TextField label="Role" value={item.role} onChange={(role) => set((it) => ({ ...it, role }))} />
                </div>
                <TextField label="Rating (0–5)" type="number" value={item.rating ?? 5} onChange={(rating) => set((it) => ({ ...it, rating }))} />
                <ImageUploader label="Portrait" value={item.avatar} onChange={(avatar) => set((it) => ({ ...it, avatar }))} folder="site/testimonials" />
                <p className="-mt-3 text-xs text-gray-500">Optional — initials are shown when no portrait is uploaded.</p>
              </div>
            )}
          />
        </Section>
      </>
    ),
  },
  {
    key: 'franchise_testimonials',
    label: 'Franchise testimonials',
    description: 'Franchisee quotes on the /enterprise/franchise page.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Copy">
          <TextField label="Eyebrow" value={value.eyebrow} onChange={(eyebrow) => onChange({ eyebrow })} />
          <TextField label="Heading" value={value.heading} onChange={(heading) => onChange({ heading })} />
          <TextAreaField label="Paragraph" value={value.paragraph} onChange={(paragraph) => onChange({ paragraph })} />
        </Section>
        <Section title="Quotes">
          <RepeatableList
            items={value.items}
            onChange={(items) => onChange({ items })}
            makeItem={() => ({ quote: '', name: '', role: '', avatar: '', rating: 5 })}
            addLabel="Add testimonial"
            renderItem={(item, set) => (
              <div className="flex flex-col gap-3">
                <TextAreaField label="Quote" value={item.quote} onChange={(quote) => set((it) => ({ ...it, quote }))} />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField label="Name" value={item.name} onChange={(name) => set((it) => ({ ...it, name }))} />
                  <TextField label="Role" value={item.role} onChange={(role) => set((it) => ({ ...it, role }))} />
                </div>
                <TextField label="Rating (0–5)" type="number" value={item.rating ?? 5} onChange={(rating) => set((it) => ({ ...it, rating }))} />
                <ImageUploader label="Portrait" value={item.avatar} onChange={(avatar) => set((it) => ({ ...it, avatar }))} folder="site/testimonials" />
                <p className="-mt-3 text-xs text-gray-500">Optional — initials are shown when no portrait is uploaded.</p>
              </div>
            )}
          />
        </Section>
      </>
    ),
  },
  {
    key: 'collab_testimonials',
    label: 'Collab testimonials',
    description: 'Partner quotes on the /enterprise/collab page.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Copy">
          <TextField label="Eyebrow" value={value.eyebrow} onChange={(eyebrow) => onChange({ eyebrow })} />
          <TextField label="Heading" value={value.heading} onChange={(heading) => onChange({ heading })} />
          <TextAreaField label="Paragraph" value={value.paragraph} onChange={(paragraph) => onChange({ paragraph })} />
        </Section>
        <Section title="Quotes">
          <RepeatableList
            items={value.items}
            onChange={(items) => onChange({ items })}
            makeItem={() => ({ quote: '', name: '', role: '', avatar: '', rating: 5 })}
            addLabel="Add testimonial"
            renderItem={(item, set) => (
              <div className="flex flex-col gap-3">
                <TextAreaField label="Quote" value={item.quote} onChange={(quote) => set((it) => ({ ...it, quote }))} />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField label="Name" value={item.name} onChange={(name) => set((it) => ({ ...it, name }))} />
                  <TextField label="Role" value={item.role} onChange={(role) => set((it) => ({ ...it, role }))} />
                </div>
                <TextField label="Rating (0–5)" type="number" value={item.rating ?? 5} onChange={(rating) => set((it) => ({ ...it, rating }))} />
                <ImageUploader label="Portrait" value={item.avatar} onChange={(avatar) => set((it) => ({ ...it, avatar }))} folder="site/testimonials" />
                <p className="-mt-3 text-xs text-gray-500">Optional — initials are shown when no portrait is uploaded.</p>
              </div>
            )}
          />
        </Section>
      </>
    ),
  },
  {
    key: 'invest_testimonials',
    label: 'CAP/Invest testimonials',
    description: 'Investor quotes on the /enterprise/invest page.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Copy">
          <TextField label="Eyebrow" value={value.eyebrow} onChange={(eyebrow) => onChange({ eyebrow })} />
          <TextField label="Heading" value={value.heading} onChange={(heading) => onChange({ heading })} />
          <TextAreaField label="Paragraph" value={value.paragraph} onChange={(paragraph) => onChange({ paragraph })} />
        </Section>
        <Section title="Quotes">
          <RepeatableList
            items={value.items}
            onChange={(items) => onChange({ items })}
            makeItem={() => ({ quote: '', name: '', role: '', avatar: '', rating: 5 })}
            addLabel="Add testimonial"
            renderItem={(item, set) => (
              <div className="flex flex-col gap-3">
                <TextAreaField label="Quote" value={item.quote} onChange={(quote) => set((it) => ({ ...it, quote }))} />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField label="Name" value={item.name} onChange={(name) => set((it) => ({ ...it, name }))} />
                  <TextField label="Role" value={item.role} onChange={(role) => set((it) => ({ ...it, role }))} />
                </div>
                <TextField label="Rating (0–5)" type="number" value={item.rating ?? 5} onChange={(rating) => set((it) => ({ ...it, rating }))} />
                <ImageUploader label="Portrait" value={item.avatar} onChange={(avatar) => set((it) => ({ ...it, avatar }))} folder="site/testimonials" />
                <p className="-mt-3 text-xs text-gray-500">Optional — initials are shown when no portrait is uploaded.</p>
              </div>
            )}
          />
        </Section>
      </>
    ),
  },
  {
    key: 'news_home',
    label: 'Latest updates (homepage)',
    description:
      'One stream mixing your journal posts with social posts you add here. Journal posts come from the News list automatically — you only add the social ones.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Copy">
          <TextField label="Heading" value={value.heading} onChange={(heading) => onChange({ heading })} />
          <TextAreaField label="Paragraph" value={value.paragraph} onChange={(paragraph) => onChange({ paragraph })} />
          <TextField label="Carousel hint label" value={value.scrollLabel} onChange={(scrollLabel) => onChange({ scrollLabel })} />
          <TextAreaField
            label="Follow strip text"
            rows={2}
            value={value.followText}
            onChange={(followText) => onChange({ followText })}
          />
          <p className="-mt-3 text-xs text-gray-500">Sits next to the social links at the bottom of the section — separate from the paragraph above.</p>
        </Section>
        <Section
          title="Social posts"
          description="Add a post from Instagram, Facebook or anywhere else. Cards are ordered newest first across both journal and social, so the date is what decides where a post lands — not the order of this list. Six show on the homepage."
        >
          <RepeatableList
            items={value.items}
            onChange={(items) => onChange({ items })}
            makeItem={() => ({ platform: 'instagram', image: '', title: '', caption: '', href: '', postedAt: '' })}
            addLabel="Add post"
            renderItem={(item, set) => (
              <div className="flex flex-col gap-3">
                <ImageUploader value={item.image} onChange={(image) => set((it) => ({ ...it, image }))} folder="site/updates" />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <SelectField
                    label="Platform"
                    value={item.platform}
                    onChange={(platform) => set((it) => ({ ...it, platform }))}
                    options={PLATFORM_KEYS}
                  />
                  <TextField
                    label="Date posted"
                    type="date"
                    value={item.postedAt}
                    onChange={(postedAt) => set((it) => ({ ...it, postedAt }))}
                  />
                </div>
                <TextField label="Title" value={item.title} onChange={(title) => set((it) => ({ ...it, title }))} />
                <TextAreaField label="Caption" rows={2} value={item.caption} onChange={(caption) => set((it) => ({ ...it, caption }))} />
                <TextField label="Link to the post" value={item.href} onChange={(href) => set((it) => ({ ...it, href }))} />
                <p className="-mt-3 text-xs text-gray-500">
                  Paste the post&apos;s own URL — the card opens it in a new tab. Leave the date empty and the post falls to the end of the stream.
                </p>
              </div>
            )}
          />
        </Section>
      </>
    ),
  },
  {
    key: 'cta_home',
    label: 'Closing call to action',
    description: 'The dark panel that closes the homepage.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Copy">
          <TextAreaField label="Heading" rows={2} value={value.heading} onChange={(heading) => onChange({ heading })} />
          <p className="-mt-3 text-xs text-gray-500">{emphasisHint}</p>
          <TextAreaField label="Paragraph" value={value.paragraph} onChange={(paragraph) => onChange({ paragraph })} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Button label" value={value.ctaLabel} onChange={(ctaLabel) => onChange({ ctaLabel })} />
            <TextField label="Button link" value={value.ctaHref} onChange={(ctaHref) => onChange({ ctaHref })} />
          </div>
        </Section>
        <Section title="Photo">
          <ImageUploader label="Panel image" value={value.image} onChange={(image) => onChange({ image })} folder="site/cta" />
        </Section>
      </>
    ),
  },
  {
    key: 'navbar',
    label: 'Navigation',
    description: 'Top navigation links.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Links">
          <RepeatableList
            items={value.links}
            onChange={(links) => onChange({ links })}
            makeItem={() => ({ label: '', to: '/' })}
            addLabel="Add link"
            renderItem={(item, set) => (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <TextField label="Label" value={item.label} onChange={(label) => set((it) => ({ ...it, label }))} />
                <TextField label="Route" value={item.to} onChange={(to) => set((it) => ({ ...it, to }))} />
              </div>
            )}
          />
        </Section>
        <Section title="Enquire button">
          <TextField label="Button label" value={value.enquireLabel} onChange={(enquireLabel) => onChange({ enquireLabel })} />
        </Section>
        <Section title="WhatsApp" description="Shown when the footer's social links include a WhatsApp entry.">
          <TextAreaField
            label="Prefilled join message"
            rows={2}
            value={value.whatsappMessage}
            onChange={(whatsappMessage) => onChange({ whatsappMessage })}
          />
          <TextField
            label="Dialog heading"
            value={value.whatsappDialogHeading}
            onChange={(whatsappDialogHeading) => onChange({ whatsappDialogHeading })}
          />
          <TextAreaField
            label="Dialog paragraph"
            rows={3}
            value={value.whatsappDialogParagraph}
            onChange={(whatsappDialogParagraph) => onChange({ whatsappDialogParagraph })}
          />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField
              label={'"Join the updates group" button'}
              value={value.whatsappJoinLabel}
              onChange={(whatsappJoinLabel) => onChange({ whatsappJoinLabel })}
            />
            <TextField
              label={'"Chat with our team" button'}
              value={value.whatsappChatLabel}
              onChange={(whatsappChatLabel) => onChange({ whatsappChatLabel })}
            />
          </div>
        </Section>
      </>
    ),
  },
  {
    key: 'footer',
    label: 'Footer',
    description: 'Contact details and links in the footer.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Contact details">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Email" value={value.email} onChange={(email) => onChange({ email })} />
            <TextField label="Phone" value={value.phone} onChange={(phone) => onChange({ phone })} />
          </div>
          <TextField label="Studio address" value={value.studio} onChange={(studio) => onChange({ studio })} />
        </Section>
        <Section
          title="Postal address"
          description="Fill these in and the footer prints them instead of the studio line above. They are also what search engines read as the business address, so a partial address is worse than none — a blank field is left out of that markup rather than guessed at."
        >
          <TextField label="Street" value={value.addressStreet} onChange={(addressStreet) => onChange({ addressStreet })} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <TextField label="City" value={value.addressLocality} onChange={(addressLocality) => onChange({ addressLocality })} />
            <TextField label="State" value={value.addressRegion} onChange={(addressRegion) => onChange({ addressRegion })} />
            <TextField label="ZIP" value={value.addressPostalCode} onChange={(addressPostalCode) => onChange({ addressPostalCode })} />
          </div>
          <TextField label="Country code" value={value.addressCountry} onChange={(addressCountry) => onChange({ addressCountry })} />
        </Section>
        <Section
          title="Legal identity and licensing"
          description="Printed at the foot of the plate and published as the business's structured data. The legal name is the registered entity, which is usually not the same string as the copyright line."
        >
          <TextField label="Registered entity name" value={value.legalName} onChange={(legalName) => onChange({ legalName })} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Licence label" value={value.licenseLabel} onChange={(licenseLabel) => onChange({ licenseLabel })} />
            <TextField label="Licence number" value={value.licenseNumber} onChange={(licenseNumber) => onChange({ licenseNumber })} />
          </div>
          <p className="-mt-3 text-xs text-gray-500">e.g. label &ldquo;TREC Broker Licence&rdquo;, number &ldquo;#123456&rdquo;. Leave both blank to hide the line.</p>
        </Section>
        <Section title="Quick links">
          <TextField label="Column heading" value={value.quickLinksHeading} onChange={(quickLinksHeading) => onChange({ quickLinksHeading })} />
          <RepeatableList
            items={value.quickLinks}
            onChange={(quickLinks) => onChange({ quickLinks })}
            makeItem={() => ({ label: '', href: '/' })}
            addLabel="Add link"
            renderItem={(item, set) => (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <TextField label="Label" value={item.label} onChange={(label) => set((it) => ({ ...it, label }))} />
                <TextField label="Link" value={item.href} onChange={(href) => set((it) => ({ ...it, href }))} />
              </div>
            )}
          />
        </Section>
        <Section title="Portfolio column">
          <TextField label="Column heading" value={value.portfolioHeading} onChange={(portfolioHeading) => onChange({ portfolioHeading })} />
          <TextField label={'"All properties" link'} value={value.allPropertiesLabel} onChange={(allPropertiesLabel) => onChange({ allPropertiesLabel })} />
          <p className="-mt-3 text-xs text-gray-500">The properties listed here come from the Properties list, in sort order.</p>
        </Section>
        <Section
          title="Property strip"
          description="The three property cards under the closing CTA. On a property page the strip heads itself “Similar properties” and picks the closest matches; everywhere else it uses the copy below and shows the first three properties in sort order."
        >
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Eyebrow" value={value.exploreEyebrow} onChange={(exploreEyebrow) => onChange({ exploreEyebrow })} />
            <TextField label="Heading" value={value.exploreHeading} onChange={(exploreHeading) => onChange({ exploreHeading })} />
          </div>
          <TextField label="Link label" value={value.viewAllLabel} onChange={(viewAllLabel) => onChange({ viewAllLabel })} />
        </Section>
        <Section title="Social links" description="A row with no URL (or the old placeholder “#”) is hidden on the site. The URLs are also what search engines read as this business's verified profiles.">
          <TextField label="Column heading" value={value.socialHeading} onChange={(socialHeading) => onChange({ socialHeading })} />
          <RepeatableList
            items={value.socials}
            onChange={(socials) => onChange({ socials })}
            makeItem={() => ({ label: '', href: '' })}
            addLabel="Add social"
            renderItem={(item, set) => (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <TextField label="Label" value={item.label} onChange={(label) => set((it) => ({ ...it, label }))} />
                <TextField label="Link" value={item.href} onChange={(href) => set((it) => ({ ...it, href }))} />
              </div>
            )}
          />
        </Section>
        <Section title="Copyright bar">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Left text" value={value.copyrightLeft} onChange={(copyrightLeft) => onChange({ copyrightLeft })} />
            <TextField label="Right text" value={value.copyrightRight} onChange={(copyrightRight) => onChange({ copyrightRight })} />
          </div>
          <TextField label="“Back to top” label" value={value.backToTopLabel} onChange={(backToTopLabel) => onChange({ backToTopLabel })} />
          <RepeatableList
            items={value.legalLinks}
            onChange={(legalLinks) => onChange({ legalLinks })}
            makeItem={() => ({ label: '', href: '/' })}
            addLabel="Add legal link"
            renderItem={(item, set) => (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <TextField label="Label" value={item.label} onChange={(label) => set((it) => ({ ...it, label }))} />
                <TextField label="Link" value={item.href} onChange={(href) => set((it) => ({ ...it, href }))} />
              </div>
            )}
          />
          <p className="-mt-3 text-xs text-gray-500">Privacy Policy and Terms of Use ship with the site at /privacy and /terms. Point a row anywhere else and check the page exists first — a footer link that 404s is worse than one link fewer.</p>
        </Section>
      </>
    ),
  },
  {
    key: 'texas_map',
    label: 'Service area map',
    description: 'City coordinates for the footer’s Texas map. A property whose city isn’t listed here gets no marker.',
    Editor: ({ value, onChange }) => (
      <Section title="Cities" description={"Name must match the city in a property's address (e.g. \"Cedar Park\" for an address ending …, Cedar Park, TX …)."}>
        <RepeatableList
          items={value.cities}
          onChange={(cities) => onChange({ cities })}
          makeItem={() => ({ name: '', lat: '', lon: '' })}
          addLabel="Add city"
          renderItem={(item, set) => (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <TextField label="City" value={item.name} onChange={(name) => set((it) => ({ ...it, name }))} />
              <TextField label="Latitude" type="number" value={item.lat} onChange={(lat) => set((it) => ({ ...it, lat }))} />
              <TextField label="Longitude" type="number" value={item.lon} onChange={(lon) => set((it) => ({ ...it, lon }))} />
            </div>
          )}
        />
      </Section>
    ),
  },
  {
    key: 'about_page',
    label: 'About page',
    description: 'The full /about page — hero, firm story, principles, and founders.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Hero">
          <TextField label="Eyebrow" value={value.heroEyebrow} onChange={(heroEyebrow) => onChange({ heroEyebrow })} />
          <TextAreaField label="Heading" rows={2} value={value.heroHeading} onChange={(heroHeading) => onChange({ heroHeading })} />
          <p className="-mt-3 text-xs text-gray-500">{emphasisHint}</p>
          <TextAreaField label="Paragraph" value={value.heroParagraph} onChange={(heroParagraph) => onChange({ heroParagraph })} />
          <ImageUploader label="Hero image" value={value.heroImage} onChange={(heroImage) => onChange({ heroImage })} folder="site/about" />
        </Section>
        <Section title="The firm">
          <TextAreaField label="Heading" rows={2} value={value.firmHeading} onChange={(firmHeading) => onChange({ firmHeading })} />
          <p className="-mt-3 text-xs text-gray-500">{emphasisHint}</p>
          <TextAreaField label="Paragraph 1" value={value.firmParagraph1} onChange={(firmParagraph1) => onChange({ firmParagraph1 })} />
          <TextAreaField label="Paragraph 2" value={value.firmParagraph2} onChange={(firmParagraph2) => onChange({ firmParagraph2 })} />
          <TextField label="Button label" value={value.ctaLabel} onChange={(ctaLabel) => onChange({ ctaLabel })} />
        </Section>
        <Section title="Stats">
          <RepeatableList
            items={value.stats}
            onChange={(stats) => onChange({ stats })}
            makeItem={() => ({ value: '', label: '' })}
            addLabel="Add stat"
            renderItem={(item, set) => (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <TextField label="Value" type="number" value={item.value} onChange={(v) => set((it) => ({ ...it, value: v }))} />
                <TextField label="Label" value={item.label} onChange={(label) => set((it) => ({ ...it, label }))} />
              </div>
            )}
          />
        </Section>
        <Section title="Principles">
          <RepeatableList
            items={value.principles}
            onChange={(principles) => onChange({ principles })}
            makeItem={() => ({ title: '', body: '' })}
            addLabel="Add principle"
            renderItem={(item, set) => (
              <div className="flex flex-col gap-3">
                <TextField label="Title" value={item.title} onChange={(title) => set((it) => ({ ...it, title }))} />
                <TextAreaField label="Body" value={item.body} onChange={(body) => set((it) => ({ ...it, body }))} />
              </div>
            )}
          />
        </Section>
        <Section title="Founders">
          <RepeatableList
            items={value.founders}
            onChange={(founders) => onChange({ founders })}
            makeItem={() => ({ name: '', role: '', image: '' })}
            addLabel="Add founder"
            renderItem={(item, set) => (
              <div className="flex flex-col gap-3">
                <ImageUploader value={item.image} onChange={(image) => set((it) => ({ ...it, image }))} folder="site/founders" />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField label="Name" value={item.name} onChange={(name) => set((it) => ({ ...it, name }))} />
                  <TextField label="Role" value={item.role} onChange={(role) => set((it) => ({ ...it, role }))} />
                </div>
              </div>
            )}
          />
          <TextAreaField label="Closing note" value={value.foundersClosing} onChange={(foundersClosing) => onChange({ foundersClosing })} />
        </Section>
        <Section title="Closing band">
          <TextAreaField label="Heading" rows={2} value={value.closingHeading} onChange={(closingHeading) => onChange({ closingHeading })} />
          <p className="-mt-3 text-xs text-gray-500">{emphasisHint}</p>
          <ImageUploader label="Background image" value={value.closingImage} onChange={(closingImage) => onChange({ closingImage })} folder="site/about" />
        </Section>
      </>
    ),
  },
  {
    key: 'contact_page',
    label: 'Contact page',
    description: 'The /contact page — hero copy and contact details.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Hero">
          <TextField label="Eyebrow" value={value.heroEyebrow} onChange={(heroEyebrow) => onChange({ heroEyebrow })} />
          <TextAreaField label="Heading" rows={2} value={value.heroHeading} onChange={(heroHeading) => onChange({ heroHeading })} />
          <p className="-mt-3 text-xs text-gray-500">{emphasisHint}</p>
          <TextAreaField label="Paragraph" value={value.heroParagraph} onChange={(heroParagraph) => onChange({ heroParagraph })} />
          <TextField label="Subheading" value={value.heroSubheading} onChange={(heroSubheading) => onChange({ heroSubheading })} />
          <p className="-mt-3 text-xs text-gray-500">The smaller line under the eyebrow (e.g. "Start a Conversation").</p>
        </Section>
        <Section title="Contact details">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Email" value={value.email} onChange={(email) => onChange({ email })} />
            <TextField label="Phone" value={value.phone} onChange={(phone) => onChange({ phone })} />
          </div>
          <TextField label="Location" value={value.location} onChange={(location) => onChange({ location })} />
        </Section>
        <Section title="Social links" description="Shown as a row of icons on the contact page. A row with no URL (or “#”) is hidden.">
          <RepeatableList
            items={value.socials}
            onChange={(socials) => onChange({ socials })}
            makeItem={() => ({ label: '', href: '' })}
            addLabel="Add social"
            renderItem={(item, set) => (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <TextField label="Label" value={item.label} onChange={(label) => set((it) => ({ ...it, label }))} />
                <TextField label="Link" value={item.href} onChange={(href) => set((it) => ({ ...it, href }))} />
              </div>
            )}
          />
        </Section>
        <Section title="Form panel">
          <TextField label="Eyebrow" value={value.formEyebrow} onChange={(formEyebrow) => onChange({ formEyebrow })} />
          <TextAreaField label="Heading" rows={2} value={value.formHeading} onChange={(formHeading) => onChange({ formHeading })} />
          <TextAreaField label="Paragraph" value={value.formParagraph} onChange={(formParagraph) => onChange({ formParagraph })} />
        </Section>
        <Section title="Texas coverage band">
          <TextField label="Eyebrow" value={value.mapEyebrow} onChange={(mapEyebrow) => onChange({ mapEyebrow })} />
          <TextAreaField label="Heading" rows={2} value={value.mapHeading} onChange={(mapHeading) => onChange({ mapHeading })} />
          <TextAreaField label="Paragraph" value={value.mapParagraph} onChange={(mapParagraph) => onChange({ mapParagraph })} />
          <TextField label="Map search query" value={value.mapQuery} onChange={(mapQuery) => onChange({ mapQuery })} />
          <p className="-mt-3 text-xs text-gray-500">What the embedded Google Map searches for, e.g. "Texas, USA" or a specific city.</p>
        </Section>
      </>
    ),
  },
  {
    key: 'faq_page',
    label: 'FAQ page',
    description: 'The /faq page, under the About menu — hero, the questions themselves, and the closing band.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Hero">
          <TextField label="Eyebrow" value={value.heroEyebrow} onChange={(heroEyebrow) => onChange({ heroEyebrow })} />
          <TextAreaField label="Heading" rows={2} value={value.heroHeading} onChange={(heroHeading) => onChange({ heroHeading })} />
          <p className="-mt-3 text-xs text-gray-500">{emphasisHint}</p>
          <TextAreaField label="Paragraph" value={value.heroParagraph} onChange={(heroParagraph) => onChange({ heroParagraph })} />
        </Section>
        <Section
          title="Questions"
          description="Topic groups the page in the order the topics first appear here, so move a row to move it on the page. A question with no answer is left off the page and out of its structured data — fill both or delete the row."
        >
          <RepeatableList
            items={value.items ?? []}
            onChange={(items) => onChange({ items })}
            makeItem={() => ({ category: '', question: '', answer: '' })}
            addLabel="Add question"
            renderItem={(item, set) => (
              <div className="flex flex-col gap-3">
                <TextField label="Topic" value={item.category} onChange={(category) => set((it) => ({ ...it, category }))} />
                <TextAreaField label="Question" rows={2} value={item.question} onChange={(question) => set((it) => ({ ...it, question }))} />
                <TextAreaField label="Answer" rows={5} value={item.answer} onChange={(answer) => set((it) => ({ ...it, answer }))} />
                <p className="-mt-3 text-xs text-gray-500">
                  Lead with the answer itself — the first sentence is what a search result or an AI assistant quotes, and it
                  has to make sense on its own. Link to the page that covers it in full with [link text](/properties); an
                  address starting with http opens in a new tab.
                </p>
              </div>
            )}
          />
        </Section>
        <Section title="Search and filter labels">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Search placeholder" value={value.searchPlaceholder} onChange={(searchPlaceholder) => onChange({ searchPlaceholder })} />
            <TextField label={'"All topics" chip'} value={value.allLabel} onChange={(allLabel) => onChange({ allLabel })} />
            <TextField label="No-results heading" value={value.emptyHeading} onChange={(emptyHeading) => onChange({ emptyHeading })} />
            <TextField label="No-results reset link" value={value.emptyResetLabel} onChange={(emptyResetLabel) => onChange({ emptyResetLabel })} />
          </div>
        </Section>
        <Section title="Closing band" description="Leave the heading blank to hide this band entirely.">
          <TextField label="Eyebrow" value={value.closingEyebrow} onChange={(closingEyebrow) => onChange({ closingEyebrow })} />
          <TextAreaField label="Heading" rows={2} value={value.closingHeading} onChange={(closingHeading) => onChange({ closingHeading })} />
          <p className="-mt-3 text-xs text-gray-500">{emphasisHint}</p>
          <TextAreaField label="Paragraph" value={value.closingParagraph} onChange={(closingParagraph) => onChange({ closingParagraph })} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Primary label" value={value.ctaLabel} onChange={(ctaLabel) => onChange({ ctaLabel })} />
            <TextField label="Primary link" value={value.ctaHref} onChange={(ctaHref) => onChange({ ctaHref })} />
            <TextField label="Secondary label" value={value.ctaSecondaryLabel} onChange={(ctaSecondaryLabel) => onChange({ ctaSecondaryLabel })} />
            <TextField label="Secondary link" value={value.ctaSecondaryHref} onChange={(ctaSecondaryHref) => onChange({ ctaSecondaryHref })} />
          </div>
        </Section>
        <Section
          title="Search engines"
          description="Both optional — left blank, Google is given the hero heading and paragraph above. The questions are also published as FAQ structured data, which is what can put them straight into a search result."
        >
          <TextField label="Browser tab and search title" value={value.seoTitle} onChange={(seoTitle) => onChange({ seoTitle })} />
          <TextAreaField label="Search description" value={value.seoDescription} onChange={(seoDescription) => onChange({ seoDescription })} />
        </Section>
      </>
    ),
  },
  {
    key: 'enterprise_page',
    label: 'Enterprise page',
    description: 'The /enterprise page — hero, capabilities, record, and closing band.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Hero">
          <TextField label="Eyebrow" value={value.heroEyebrow} onChange={(heroEyebrow) => onChange({ heroEyebrow })} />
          <TextAreaField label="Heading" rows={2} value={value.heroHeading} onChange={(heroHeading) => onChange({ heroHeading })} />
          <p className="-mt-3 text-xs text-gray-500">{emphasisHint}</p>
          <TextAreaField label="Paragraph" value={value.heroParagraph} onChange={(heroParagraph) => onChange({ heroParagraph })} />
          <ImageUploader label="Banner image" value={value.heroImage} onChange={(heroImage) => onChange({ heroImage })} folder="site/enterprise" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Button label" value={value.ctaLabel} onChange={(ctaLabel) => onChange({ ctaLabel })} />
            <TextField label="Button link" value={value.ctaHref} onChange={(ctaHref) => onChange({ ctaHref })} />
          </div>
        </Section>
        <Section title="Capabilities">
          <TextAreaField label="Heading" rows={2} value={value.capabilitiesHeading} onChange={(capabilitiesHeading) => onChange({ capabilitiesHeading })} />
          <TextAreaField
            label="Subheading"
            rows={2}
            value={value.capabilitiesSubheading}
            onChange={(capabilitiesSubheading) => onChange({ capabilitiesSubheading })}
          />
          <TextField label="Sidebar label" value={value.practiceLabel} onChange={(practiceLabel) => onChange({ practiceLabel })} />
          <RepeatableList
            items={value.capabilities}
            onChange={(capabilities) => onChange({ capabilities })}
            makeItem={() => ({ title: '', body: '', image: '', href: '' })}
            addLabel="Add capability"
            renderItem={(item, set) => (
              <div className="flex flex-col gap-3">
                <TextField label="Title" value={item.title} onChange={(title) => set((it) => ({ ...it, title }))} />
                <TextAreaField label="Body" value={item.body} onChange={(body) => set((it) => ({ ...it, body }))} />
                <ImageUploader label="Service image" value={item.image} onChange={(image) => set((it) => ({ ...it, image }))} folder="site/enterprise/services" />
                <TextField label="Service link" value={item.href} onChange={(href) => set((it) => ({ ...it, href }))} />
              </div>
            )}
          />
        </Section>
        <Section title="Record">
          <RepeatableList
            items={value.stats}
            onChange={(stats) => onChange({ stats })}
            makeItem={() => ({ value: '', label: '' })}
            addLabel="Add stat"
            renderItem={(item, set) => (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <TextField label="Value" value={item.value} onChange={(v) => set((it) => ({ ...it, value: v }))} />
                <TextField label="Label" value={item.label} onChange={(label) => set((it) => ({ ...it, label }))} />
              </div>
            )}
          />
        </Section>
        <Section title="Closing band">
          <TextAreaField label="Heading" rows={2} value={value.closingHeading} onChange={(closingHeading) => onChange({ closingHeading })} />
          <p className="-mt-3 text-xs text-gray-500">{emphasisHint}</p>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Button label" value={value.closingLabel} onChange={(closingLabel) => onChange({ closingLabel })} />
            <TextField label="Button link" value={value.closingHref} onChange={(closingHref) => onChange({ closingHref })} />
          </div>
        </Section>
      </>
    ),
  },
  {
    key: 'interiors_page',
    label: 'Interiors catalog',
    description: 'The /enterprise/interiors tier grid and every typology detail page — one entry per finish option.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Introduction">
          <TextAreaField label="Heading" rows={2} value={value.heading} onChange={(heading) => onChange({ heading })} />
          <TextAreaField label="Paragraph" rows={3} value={value.paragraph} onChange={(paragraph) => onChange({ paragraph })} />
        </Section>
        <Section title="Finish options" description="Use a short, unique URL slug for each option.">
          <RepeatableList
            items={value.options ?? []}
            onChange={(options) => onChange({ options })}
            makeItem={() => ({
              slug: '', tier: TIERS[0], name: '', category: '', pricePerSqft: '',
              thumbnail: '', beforeImage: '', heroImage: '', images: [], description: '', videoUrl: '', specs: [],
            })}
            addLabel="Add option"
            renderItem={(item, set) => (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField label="Name" value={item.name} onChange={(name) => set((it) => ({ ...it, name }))} />
                  <TextField label="URL slug" value={item.slug} onChange={(slug) => set((it) => ({ ...it, slug }))} />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <SelectField label="Tier" value={item.tier} onChange={(tier) => set((it) => ({ ...it, tier }))} options={TIERS} />
                  <TextField label="Category" value={item.category} onChange={(category) => set((it) => ({ ...it, category }))} />
                  <TextField label="Price per SF" value={item.pricePerSqft} onChange={(pricePerSqft) => set((it) => ({ ...it, pricePerSqft }))} />
                </div>
                <ImageUploader label="Thumbnail (grid card)" value={item.thumbnail} onChange={(thumbnail) => set((it) => ({ ...it, thumbnail }))} folder="site/interiors" />
                <ImageUploader label="Before image (comparison)" value={item.beforeImage} onChange={(beforeImage) => set((it) => ({ ...it, beforeImage }))} folder="site/interiors" />
                <ImageUploader label="After image (detail hero)" value={item.heroImage} onChange={(heroImage) => set((it) => ({ ...it, heroImage }))} folder="site/interiors" />
                <div>
                  <span className="text-xs font-medium text-gray-500">Image set</span>
                  <div className="mt-2">
                    <RepeatableList
                      items={item.images ?? []}
                      onChange={(images) => set((it) => ({ ...it, images: resolveNext(images, it.images ?? []) }))}
                      makeItem={() => ''}
                      addLabel="Add image"
                      layout="grid"
                      renderItem={(url, setUrl) => <ImageUploader value={url} onChange={setUrl} folder="site/interiors" hint={false} />}
                    />
                    <ImageFormatHint className="mt-2" />
                  </div>
                </div>
                <TextAreaField label="Description" rows={4} value={item.description} onChange={(description) => set((it) => ({ ...it, description }))} />
                <TextField label="YouTube link" value={item.videoUrl} onChange={(videoUrl) => set((it) => ({ ...it, videoUrl }))} />
                <div>
                  <span className="text-xs font-medium text-gray-500">Specifications</span>
                  <div className="mt-2">
                    <RepeatableList
                      items={item.specs ?? []}
                      onChange={(specs) => set((it) => ({ ...it, specs: resolveNext(specs, it.specs ?? []) }))}
                      makeItem={() => ({ label: '', value: '' })}
                      addLabel="Add spec"
                      renderItem={(spec, setSpec) => (
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                          <TextField label="Label" value={spec.label} onChange={(label) => setSpec({ ...spec, label })} />
                          <TextField label="Value" value={spec.value} onChange={(value) => setSpec({ ...spec, value })} />
                        </div>
                      )}
                    />
                  </div>
                </div>
              </div>
            )}
          />
        </Section>
      </>
    ),
  },
  {
    key: 'interiors_gallery',
    label: 'Interiors — finished spaces',
    description: 'Real units finished with the catalog above. Shown at /enterprise/interiors/gallery, filterable by property and tier.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Copy">
          <TextField label="Heading" value={value.heading} onChange={(heading) => onChange({ heading })} />
        </Section>
        <Section title="Entries" description="Option slugs are comma-separated, matching the slugs set in the Interiors catalog.">
          <RepeatableList
            items={value.entries ?? []}
            onChange={(entries) => onChange({ entries })}
            makeItem={() => ({ slug: '', propertySlug: '', unitLabel: '', tier: TIERS[0], optionSlugs: '', photos: [] })}
            addLabel="Add entry"
            renderItem={(item, set) => (
              <div className="flex flex-col gap-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField label="URL slug" value={item.slug} onChange={(slug) => set((it) => ({ ...it, slug }))} />
                  <SelectField label="Tier" value={item.tier} onChange={(tier) => set((it) => ({ ...it, tier }))} options={TIERS} />
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField label="Property slug" value={item.propertySlug} onChange={(propertySlug) => set((it) => ({ ...it, propertySlug }))} />
                  <TextField label="Unit label" value={item.unitLabel} onChange={(unitLabel) => set((it) => ({ ...it, unitLabel }))} />
                </div>
                <TextField label="Option slugs used" value={item.optionSlugs} onChange={(optionSlugs) => set((it) => ({ ...it, optionSlugs }))} />
                <div>
                  <span className="text-xs font-medium text-gray-500">Photos</span>
                  <div className="mt-2">
                    <RepeatableList
                      items={item.photos ?? []}
                      onChange={(photos) => set((it) => ({ ...it, photos: resolveNext(photos, it.photos ?? []) }))}
                      makeItem={() => ''}
                      addLabel="Add photo"
                      layout="grid"
                      renderItem={(url, setUrl) => <ImageUploader value={url} onChange={setUrl} folder="site/interiors-gallery" hint={false} />}
                    />
                    <ImageFormatHint className="mt-2" />
                  </div>
                </div>
              </div>
            )}
          />
        </Section>
      </>
    ),
  },
  {
    key: 'franchise_page',
    label: 'Franchise page',
    description: 'The /enterprise/franchise page — existing franchisees and the open call for new operators.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Hero">
          <TextField label="Eyebrow" value={value.heroEyebrow} onChange={(heroEyebrow) => onChange({ heroEyebrow })} />
          <TextAreaField label="Heading" rows={2} value={value.heading} onChange={(heading) => onChange({ heading })} />
          <TextAreaField label="Paragraph" value={value.paragraph} onChange={(paragraph) => onChange({ paragraph })} />
          <ImageUploader label="Banner image" value={value.heroImage} onChange={(heroImage) => onChange({ heroImage })} folder="site/franchise" />
        </Section>
        <Section title="Existing franchisees" description="Only list a brand once it has actually signed — this shows publicly as fact.">
          <RepeatableList
            items={value.existingFranchisees ?? []}
            onChange={(existingFranchisees) => onChange({ existingFranchisees })}
            makeItem={() => ({ brandName: '', logo: '', image: '', propertySlug: '', blurb: '' })}
            addLabel="Add franchisee"
            renderItem={(item, set) => (
              <div className="flex flex-col gap-3">
                <ImageUploader label="Storefront photo" value={item.image} onChange={(image) => set((it) => ({ ...it, image }))} folder="site/franchise" />
                <ImageUploader label="Logo" value={item.logo} onChange={(logo) => set((it) => ({ ...it, logo }))} folder="site/franchise" />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField label="Brand name" value={item.brandName} onChange={(brandName) => set((it) => ({ ...it, brandName }))} />
                  <TextField label="Property slug" value={item.propertySlug} onChange={(propertySlug) => set((it) => ({ ...it, propertySlug }))} />
                </div>
                <TextAreaField label="Blurb" value={item.blurb} onChange={(blurb) => set((it) => ({ ...it, blurb }))} />
              </div>
            )}
          />
        </Section>
        <Section title="Open to new franchises">
          <TextAreaField label="Paragraph" value={value.openToNew?.paragraph} onChange={(paragraph) => onChange({ openToNew: { ...value.openToNew, paragraph } })} />
          <TextField label="Footprint range" value={value.openToNew?.footprintRange} onChange={(footprintRange) => onChange({ openToNew: { ...value.openToNew, footprintRange } })} />
          <div>
            <span className="text-xs font-medium text-gray-500">Why partner with us</span>
            <div className="mt-2">
              <RepeatableList
                items={value.openToNew?.whyPartner ?? []}
                onChange={(whyPartner) => onChange({ openToNew: (o) => ({ ...o, whyPartner: resolveNext(whyPartner, o?.whyPartner ?? []) }) })}
                makeItem={() => ''}
                addLabel="Add point"
                renderItem={(item, set) => <TextField value={item} onChange={set} />}
              />
            </div>
          </div>
        </Section>
      </>
    ),
  },
  {
    key: 'collab_page',
    label: 'Collab page',
    description: 'The /enterprise/collab page — joint-venture partnerships.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Hero">
          <TextField label="Eyebrow" value={value.heroEyebrow} onChange={(heroEyebrow) => onChange({ heroEyebrow })} />
          <TextAreaField label="Heading" rows={2} value={value.heading} onChange={(heading) => onChange({ heading })} />
          <TextAreaField label="Paragraph" value={value.paragraph} onChange={(paragraph) => onChange({ paragraph })} />
          <ImageUploader label="Banner image" value={value.heroImage} onChange={(heroImage) => onChange({ heroImage })} folder="site/collab" />
        </Section>
        <Section title="Existing partnerships" description="Only list a partnership once it is actually in place — this shows publicly as fact.">
          <RepeatableList
            items={value.existingPartnerships ?? []}
            onChange={(existingPartnerships) => onChange({ existingPartnerships })}
            makeItem={() => ({ partnerName: '', concept: '', image: '', propertySlug: '', summary: '' })}
            addLabel="Add partnership"
            renderItem={(item, set) => (
              <div className="flex flex-col gap-3">
                <ImageUploader label="Photo" value={item.image} onChange={(image) => set((it) => ({ ...it, image }))} folder="site/collab" />
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <TextField label="Partner name" value={item.partnerName} onChange={(partnerName) => set((it) => ({ ...it, partnerName }))} />
                  <TextField label="Concept" value={item.concept} onChange={(concept) => set((it) => ({ ...it, concept }))} />
                </div>
                <TextField label="Property slug" value={item.propertySlug} onChange={(propertySlug) => set((it) => ({ ...it, propertySlug }))} />
                <TextAreaField label="Summary" value={item.summary} onChange={(summary) => set((it) => ({ ...it, summary }))} />
              </div>
            )}
          />
        </Section>
        <Section title="How the partnership model works">
          <TextAreaField label="What we contribute" value={value.howItWorks?.contributesUs} onChange={(contributesUs) => onChange({ howItWorks: { ...value.howItWorks, contributesUs } })} />
          <TextAreaField label="What the partner contributes" value={value.howItWorks?.contributesPartner} onChange={(contributesPartner) => onChange({ howItWorks: { ...value.howItWorks, contributesPartner } })} />
          <TextAreaField label="Equity & decision-making" value={value.howItWorks?.equitySplit} onChange={(equitySplit) => onChange({ howItWorks: { ...value.howItWorks, equitySplit } })} />
          <TextAreaField label="Ideal partner profile" value={value.howItWorks?.idealPartner} onChange={(idealPartner) => onChange({ howItWorks: { ...value.howItWorks, idealPartner } })} />
        </Section>
      </>
    ),
  },
  {
    key: 'invest_page',
    label: 'CAP/Invest page',
    description: 'The /enterprise/invest page — the two investment tracks.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Hero">
          <TextField label="Eyebrow" value={value.heroEyebrow} onChange={(heroEyebrow) => onChange({ heroEyebrow })} />
          <TextAreaField label="Heading" rows={2} value={value.heading} onChange={(heading) => onChange({ heading })} />
          <TextAreaField label="Paragraph" value={value.paragraph} onChange={(paragraph) => onChange({ paragraph })} />
          <ImageUploader label="Banner image" value={value.heroImage} onChange={(heroImage) => onChange({ heroImage })} folder="site/invest" />
        </Section>
        <Section title="Planning-phase investment">
          <TextAreaField label="Description" value={value.planningPhase?.description} onChange={(description) => onChange({ planningPhase: { ...value.planningPhase, description } })} />
          <TextField label="Entry cost profile" value={value.planningPhase?.entryCost} onChange={(entryCost) => onChange({ planningPhase: { ...value.planningPhase, entryCost } })} />
          <TextField label="Timeline" value={value.planningPhase?.timeline} onChange={(timeline) => onChange({ planningPhase: { ...value.planningPhase, timeline } })} />
          <TextField label="Risk profile" value={value.planningPhase?.riskProfile} onChange={(riskProfile) => onChange({ planningPhase: { ...value.planningPhase, riskProfile } })} />
        </Section>
        <Section title="Property CAP / NNN investment">
          <TextAreaField label="Description" value={value.propertyCap?.description} onChange={(description) => onChange({ propertyCap: { ...value.propertyCap, description } })} />
          <TextField label="Typical cap rate range" value={value.propertyCap?.capRateRange} onChange={(capRateRange) => onChange({ propertyCap: { ...value.propertyCap, capRateRange } })} />
          <TextField label="Lease structure" value={value.propertyCap?.leaseStructure} onChange={(leaseStructure) => onChange({ propertyCap: { ...value.propertyCap, leaseStructure } })} />
          <TextField label="Passive-income note" value={value.propertyCap?.passiveIncomeNote} onChange={(passiveIncomeNote) => onChange({ propertyCap: { ...value.propertyCap, passiveIncomeNote } })} />
        </Section>
        <Section title="CAP / NNN deals" description="The deals shown on this page, on /properties and at /cap-properties.">
          <p className="text-sm text-gray-600">
            Each deal is its own listing now — photo, unit, size, price, cap rate, lease term, rent and NNN figures — edited
            from <Link to="/website/cap" className="text-blue-600 underline underline-offset-4 hover:text-blue-700">CAP / NNN</Link> in the tabs above.
          </p>
        </Section>
      </>
    ),
  },
  {
    key: 'properties_page',
    label: 'Properties page',
    description: 'Hero, buttons and collection copy on the /properties listing page.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Hero">
          <TextField label="Eyebrow" value={value.heroEyebrow} onChange={(heroEyebrow) => onChange({ heroEyebrow })} />
          <TextAreaField label="Heading" rows={2} value={value.heroHeading} onChange={(heroHeading) => onChange({ heroHeading })} />
          <p className="-mt-3 text-xs text-gray-500">{emphasisHint}</p>
          <TextAreaField label="Paragraph" value={value.heroParagraph} onChange={(heroParagraph) => onChange({ heroParagraph })} />
        </Section>
        <Section title="Hero buttons">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Primary label" value={value.ctaLabel} onChange={(ctaLabel) => onChange({ ctaLabel })} />
            <TextField label="Primary link" value={value.ctaHref} onChange={(ctaHref) => onChange({ ctaHref })} />
            <TextField label="Secondary label" value={value.ctaSecondaryLabel} onChange={(ctaSecondaryLabel) => onChange({ ctaSecondaryLabel })} />
            <TextField label="Secondary link" value={value.ctaSecondaryHref} onChange={(ctaSecondaryHref) => onChange({ ctaSecondaryHref })} />
          </div>
        </Section>
        {/* No field for the hero band: it plays the published listings' own
            photographs, so there is nothing to upload and nothing that can
            fall out of step with the grid below it. */}
        <Section title="The collection">
          <TextField label="Eyebrow" value={value.curatedEyebrow} onChange={(curatedEyebrow) => onChange({ curatedEyebrow })} />
          <TextAreaField label="Heading" rows={2} value={value.curatedHeading} onChange={(curatedHeading) => onChange({ curatedHeading })} />
          <p className="-mt-3 text-xs text-gray-500">{emphasisHint}</p>
          <TextAreaField label="Paragraph" value={value.curatedParagraph} onChange={(curatedParagraph) => onChange({ curatedParagraph })} />
        </Section>
      </>
    ),
  },
  {
    key: 'news_page',
    label: 'News page',
    description: 'Hero copy on the /news listing page.',
    Editor: ({ value, onChange }) => (
      <Section title="Hero">
        <TextField label="Eyebrow" value={value.heroEyebrow} onChange={(heroEyebrow) => onChange({ heroEyebrow })} />
        <TextAreaField label="Heading" rows={2} value={value.heroHeading} onChange={(heroHeading) => onChange({ heroHeading })} />
        <p className="-mt-3 text-xs text-gray-500">{emphasisHint}</p>
        <TextAreaField label="Paragraph" value={value.heroParagraph} onChange={(heroParagraph) => onChange({ heroParagraph })} />
      </Section>
    ),
  },
  {
    key: 'property_detail_page',
    label: 'Property page (shared labels)',
    description: 'Section labels and the closing call-to-action shared by every property\'s detail page. Per-property content (name, photos, floor plans, etc.) is edited from Properties.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Not found">
          <TextField label="Heading" value={value.notFoundHeading} onChange={(notFoundHeading) => onChange({ notFoundHeading })} />
          <TextField label="Back link" value={value.notFoundBackLabel} onChange={(notFoundBackLabel) => onChange({ notFoundBackLabel })} />
        </Section>
        <Section title="Section labels">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Resources eyebrow" value={value.resourcesLabel} onChange={(resourcesLabel) => onChange({ resourcesLabel })} />
            <TextField label="Resources heading" value={value.resourcesHeading} onChange={(resourcesHeading) => onChange({ resourcesHeading })} />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Overview button (goes to the site overview)" value={value.overviewSiteLabel} onChange={(overviewSiteLabel) => onChange({ overviewSiteLabel })} />
            <TextField label="Overview button when there is no site overview" value={value.overviewEnquireLabel} onChange={(overviewEnquireLabel) => onChange({ overviewEnquireLabel })} />
            <TextField label="Highlights eyebrow" value={value.highlightsEyebrow} onChange={(highlightsEyebrow) => onChange({ highlightsEyebrow })} />
          </div>
          <TextField label="Established sites" value={value.establishedSitesLabel} onChange={(establishedSitesLabel) => onChange({ establishedSitesLabel })} />
          <TextField label="Ext. facade" value={value.extFacadeLabel} onChange={(extFacadeLabel) => onChange({ extFacadeLabel })} />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Neighborhoods eyebrow" value={value.neighborhoodsLabel} onChange={(neighborhoodsLabel) => onChange({ neighborhoodsLabel })} />
            <TextField label="Neighborhoods heading" value={value.neighborhoodsHeading} onChange={(neighborhoodsHeading) => onChange({ neighborhoodsHeading })} />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label="Videos eyebrow" value={value.videosLabel} onChange={(videosLabel) => onChange({ videosLabel })} />
            <TextField label="Videos heading" value={value.videosHeading} onChange={(videosHeading) => onChange({ videosHeading })} />
          </div>
        </Section>
        <Section title="Closing call to action">
          <TextField label="Eyebrow" value={value.closingLabel} onChange={(closingLabel) => onChange({ closingLabel })} />
          <TextField label="Heading" value={value.closingHeading} onChange={(closingHeading) => onChange({ closingHeading })} />
          <p className="-mt-3 text-xs text-gray-500">Use <code>{'{name}'}</code> for the property's name, e.g. "Interested in {'{name}'}?".</p>
          <TextAreaField label="Paragraph" rows={2} value={value.closingParagraph} onChange={(closingParagraph) => onChange({ closingParagraph })} />
          <p className="-mt-3 text-xs text-gray-500">Use <code>{'{soldPct}'}</code> for the percentage currently reserved.</p>
          <TextField label="Button label" value={value.closingCtaLabel} onChange={(closingCtaLabel) => onChange({ closingCtaLabel })} />
        </Section>
      </>
    ),
  },
  {
    key: 'property_info_page',
    label: 'Property info page (shared labels)',
    description: 'Shared labels and legal text on the /properties/:slug/info template.',
    Editor: ({ value, onChange }) => (
      <>
        <Section title="Section labels">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label={'"Listings" eyebrow'} value={value.listingsLabel} onChange={(listingsLabel) => onChange({ listingsLabel })} />
            <TextField label="Listings heading" value={value.elsewhereHeading} onChange={(elsewhereHeading) => onChange({ elsewhereHeading })} />
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <TextField label={'"Enquiries" eyebrow'} value={value.enquiriesLabel} onChange={(enquiriesLabel) => onChange({ enquiriesLabel })} />
            <TextField label="Enquiries heading" value={value.talkToTeamHeading} onChange={(talkToTeamHeading) => onChange({ talkToTeamHeading })} />
          </div>
          <TextField label="Email link label" value={value.emailLinkLabel} onChange={(emailLinkLabel) => onChange({ emailLinkLabel })} />
        </Section>
        <Section title="Legal">
          <TextAreaField
            label="Disclaimer"
            rows={4}
            value={value.legalDisclaimer}
            onChange={(legalDisclaimer) => onChange({ legalDisclaimer })}
          />
        </Section>
      </>
    ),
  },
]
