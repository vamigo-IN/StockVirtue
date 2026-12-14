'use client';

import { Info, TriangleAlert } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import type { SiteConfigView } from '@/portal/types';
import { SaveRow, SwitchRow, useGroupForm, ViewLink } from './config-form';

/** The ads.txt the website will serve for these settings. */
function preview(client: string, extra: string): string {
  const lines: string[] = [];
  if (/^ca-pub-\d{10,20}$/.test(client)) {
    lines.push(
      `google.com, ${client.replace(/^ca-/, '')}, DIRECT, f08c47fec0942fa0`,
    );
  }
  for (const l of extra.split(/\r?\n/)) if (l.trim()) lines.push(l.trim());
  return lines.join('\n');
}

export function AdsTab({
  view,
  canEdit,
}: {
  view: SiteConfigView;
  canEdit: boolean;
}) {
  const g = useGroupForm(view, 'ads');
  const off = !canEdit || g.busy;
  const adsTxt = preview(g.form.adsenseClient, g.form.adsTxt);
  // An API from before the switch sends none: the news home page, as it does.
  const homePage = g.form.homePage ?? 'news';
  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Home page</CardTitle>
          <CardDescription>
            What stockvirtue.com/ shows. Switch whenever you like: the home
            page changes within a minute, and nothing else on the site does.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <fieldset className="space-y-3">
            <legend className="sr-only">Home page</legend>
            {(
              [
                [
                  'news',
                  'News home page (takes ads)',
                  'A news front page: the top stories, the latest news, the markets, a box for each section and the Academy lessons. It takes ads like the news pages: AdSense, and the four home page places under Ads. Use it while AdSense reviews the site.',
                ],
                [
                  'app',
                  'App home page (no ads)',
                  'The page that shows the app off, as it was before. No ads ever load on it. Switch back to it once AdSense approves the site, if you like.',
                ],
              ] as const
            ).map(([value, label, hint]) => (
              <label key={value} className="flex cursor-pointer items-start gap-3 text-sm">
                <input
                  type="radio"
                  name="homePage"
                  className="mt-1"
                  checked={homePage === value}
                  onChange={() => g.set('homePage', value)}
                  disabled={off}
                />
                <span>
                  {label}
                  <span className="block text-xs text-muted-foreground">{hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
          <p className="text-xs text-muted-foreground">
            Saved with the AdSense settings below (Save at the bottom of this tab).
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Google AdSense</CardTitle>
          <CardDescription>
            Ads on the website&apos;s news pages, and on its home page while
            that is the news home page (never on its other pages, in this
            portal or in the app).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="max-w-md space-y-2">
            <Label htmlFor="adsenseClient">Publisher ID</Label>
            <Input
              id="adsenseClient"
              value={g.form.adsenseClient}
              onChange={(e) => g.set('adsenseClient', e.target.value.trim())}
              placeholder="ca-pub-1234567890123456"
              spellCheck={false}
              disabled={off}
              className="font-mono"
            />
            <p className="text-xs text-muted-foreground">
              AdSense → Account → Settings → Account information. Saving it adds
              the site-ownership tag and the ads.txt line AdSense asks for.
            </p>
          </div>
          <SwitchRow
            id="autoAds"
            label="Show AdSense ads"
            hint="Loads AdSense on the news pages (stockvirtue.com/news and the pages under it) and on the news home page; never on the app's home page, the Academy, the policies, About or Contact. Needed both for Auto ads and for the AdSense units you place under Ads. It can stay on while AdSense reviews the site: no ads show until the site is approved."
            checked={g.form.autoAds}
            onChange={(v) => g.set('autoAds', v)}
            disabled={off}
          />
          <p className="text-xs text-muted-foreground">
            In your AdSense account (Ads → By site, then edit the site) you can
            still choose the ad formats, turn off vignette and anchor ads, or
            exclude more pages with page exclusions.
          </p>
          <p className="text-xs text-muted-foreground">Switching a service on, including one that was on before, makes every website visitor choose their cookies again.</p>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">
              Visitors who haven&apos;t allowed advertising cookies
            </legend>
            <p className="text-xs text-muted-foreground">
              Every visitor is asked first (the cookie banner). Personalised ads
              only ever show to those who say yes.
            </p>
            {(
              [
                [
                  'non_personalised',
                  'See non-personalised ads',
                  'Ads chosen from the page, not from their interests or browsing.',
                ],
                [
                  'off',
                  'See no ads',
                  'Nothing from AdSense loads until they allow advertising cookies.',
                ],
              ] as const
            ).map(([value, label, hint]) => (
              <label
                key={value}
                className="flex cursor-pointer items-start gap-3 text-sm"
              >
                <input
                  type="radio"
                  name="withoutConsent"
                  className="mt-1"
                  checked={g.form.withoutConsent === value}
                  onChange={() => g.set('withoutConsent', value)}
                  disabled={off}
                />
                <span>
                  {label}
                  <span className="block text-xs text-muted-foreground">
                    {hint}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
          <Alert>
            <TriangleAlert />
            {/* Wraps on phones: the default one-line clamp cut off "Code injection". */}
            <AlertTitle className="line-clamp-none">
              Don&apos;t paste AdSense code into Code injection
            </AlertTitle>
            <AlertDescription>
              Code injection runs on every public page, so an AdSense snippet
              there would show ads on the policies, About, Contact and the
              app&apos;s home page too. The Publisher ID and the switch above
              are all AdSense needs, and they keep ads where they belong.
            </AlertDescription>
          </Alert>
          <Alert>
            <Info />
            <AlertDescription>
              AdSense approves sites with original content. Stories copied word
              for word from other sites can get an application or an account
              refused.
            </AlertDescription>
          </Alert>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Other ad networks</CardTitle>
          <CardDescription>
            For ad code or ad pages from other companies in the news pages&apos;
            ad places (Ads).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <Label htmlFor="otherNetworks">Their names</Label>
          <Input
            id="otherNetworks"
            value={g.form.otherNetworks ?? ''}
            onChange={(e) => g.set('otherNetworks', e.target.value)}
            maxLength={300}
            placeholder="Media.net, Adsterra"
            disabled={off}
          />
          <p className="text-xs text-muted-foreground">
            Separate names with commas. Visitors see them in the cookie banner
            and the privacy notice, and those ads load only for visitors who
            allow advertising cookies. Adding a name makes every visitor choose
            their cookies again.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>ads.txt</CardTitle>
          <CardDescription>
            Lists who may sell ad space on the site.{' '}
            <ViewLink href="/ads.txt">View ads.txt</ViewLink>
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="adsTxt">Lines for other ad networks</Label>
            <Textarea
              id="adsTxt"
              value={g.form.adsTxt}
              onChange={(e) => g.set('adsTxt', e.target.value)}
              rows={4}
              maxLength={10_000}
              spellCheck={false}
              disabled={off}
              placeholder="example-network.com, 12345, DIRECT"
              className="font-mono text-xs"
            />
            <p className="text-xs text-muted-foreground">
              One record per line: domain, account ID, DIRECT or RESELLER, and
              optionally the certification ID. The AdSense line is added for
              you.
            </p>
          </div>
          <div className="space-y-2">
            <Label>The website will serve</Label>
            <pre className="overflow-x-auto rounded-lg border bg-muted/50 p-3 font-mono text-xs">
              {adsTxt || '(nothing yet: /ads.txt answers 404)'}
            </pre>
          </div>
        </CardContent>
      </Card>

      <SaveRow
        canEdit={canEdit}
        permission="ads.manage"
        dirty={g.dirty}
        busy={g.busy}
        onSave={() =>
          void g.save('Saved. The website uses these ad settings now.')
        }
        onDiscard={g.reset}
      />
    </div>
  );
}
