'use client';

import { BellRing, ImagePlus, Lock, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/portal/common';
import { MediaPicker } from '@/components/portal/MediaPicker';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { api, errorMessage } from '@/portal/api';
import { formatDateTime, timeAgo } from '@/portal/format';
import { coverageLabel, type LiveDetail } from '@/portal/live';
import { useAuthors, useCategories, useTags } from '@/portal/queries';
import type { Category } from '@/portal/types';
import { notifyWait } from './Composer';
import {
  CoverageChooser,
  coverageValue,
  initialCoverage,
  type CoverageChoice,
} from './StatusActions';

type Patch = (body: Record<string, unknown>, done?: string) => Promise<boolean>;

/** Saves a change to the live blog and shows the answer everywhere. */
function usePatch(blog: LiveDetail, onBlog: (b: LiveDetail) => void): Patch {
  return async (body, done) => {
    try {
      const next = await api<LiveDetail>(`staff/live-blogs/${blog.id}`, {
        method: 'PATCH',
        body,
      });
      onBlog(next);
      if (done) toast.success(done);
      return true;
    } catch (err) {
      toast.error(errorMessage(err));
      return false;
    }
  };
}

/** A field's text: the server's, until the person types; reset when the server's changes. */
function useServerText(server: string) {
  const [value, setValue] = useState(server);
  const [prev, setPrev] = useState(server);
  if (server !== prev) {
    setPrev(server);
    setValue(server);
  }
  return [value, setValue] as const;
}

function categoryPath(c: Category, all: Category[]): string {
  const parent = c.parentId ? all.find((x) => x.id === c.parentId) : null;
  return parent ? `${parent.name} › ${c.name}` : c.name;
}

/**
 * The desk's side column: how long it runs, Featured and notifications,
 * the subject (which stories may be added), byline, picture, and search.
 * Changing them needs live.manage (Featured and notifications also
 * news.feature); everyone else on the desk sees them.
 */
export function LiveSettings({
  blog,
  onBlog,
}: {
  blog: LiveDetail;
  onBlog: (b: LiveDetail) => void;
}) {
  const patch = usePatch(blog, onBlog);
  return (
    <div className="space-y-4">
      <CoverageCard blog={blog} patch={patch} />
      <PlacementCard blog={blog} onBlog={onBlog} patch={patch} />
      <SubjectCard blog={blog} patch={patch} />
      <ImageCard blog={blog} patch={patch} />
      <SearchCard blog={blog} patch={patch} />
      <Card className="gap-2">
        <CardContent className="space-y-1 text-xs text-muted-foreground">
          <p>
            Created {formatDateTime(blog.createdAt)}
            {blog.createdBy ? ` by ${blog.createdBy}` : ''}
          </p>
          <p>
            Last changed {timeAgo(blog.updatedAt)}
            {blog.updatedBy ? ` by ${blog.updatedBy}` : ''}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

function CoverageCard({ blog, patch }: { blog: LiveDetail; patch: Patch }) {
  const [changing, setChanging] = useState(false);
  const [choice, setChoice] = useState<CoverageChoice>(() =>
    initialCoverage(blog.endsAt),
  );
  const [busy, setBusy] = useState(false);
  const from =
    blog.status === 'SCHEDULED' && blog.startsAt
      ? new Date(blog.startsAt)
      : new Date();
  const status =
    blog.status === 'LIVE'
      ? `Live since ${formatDateTime(blog.startsAt ?? blog.publishedAt)}`
      : blog.status === 'SCHEDULED'
        ? `Starts ${coverageLabel(blog.startsAt)}`
        : blog.status === 'ENDED'
          ? `Ended ${formatDateTime(blog.endedAt)}`
          : 'A draft: only the newsroom sees it.';

  async function save() {
    const end = coverageValue(choice, from);
    if ('error' in end) return toast.error(end.error);
    setBusy(true);
    const ok = await patch({ endsAt: end.endsAt }, 'Saved.');
    setBusy(false);
    if (ok) setChanging(false);
  }

  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className="text-sm">How long it runs</CardTitle>
        <CardDescription>{status}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {blog.status !== 'ENDED' && (
          <p className="text-sm">
            <span className="text-muted-foreground">Ends: </span>
            {coverageLabel(blog.endsAt)}
          </p>
        )}
        {blog.can.manage && blog.status !== 'ENDED' && !changing && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setChoice(initialCoverage(blog.endsAt));
              setChanging(true);
            }}
          >
            Change the end
          </Button>
        )}
        {changing && (
          <div className="space-y-3">
            <CoverageChooser
              value={choice}
              onChange={setChoice}
              from={from}
              idPrefix="cov-side"
            />
            <div className="flex gap-2">
              <Button size="sm" onClick={() => void save()} disabled={busy}>
                {busy ? 'Saving…' : 'Save'}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setChanging(false)}
                disabled={busy}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}
        {blog.status === 'ENDED' && blog.can.manage && (
          <p className="text-xs text-muted-foreground">
            Resume it (at the top) to run it again with a new end.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function PlacementCard({
  blog,
  onBlog,
  patch,
}: {
  blog: LiveDetail;
  onBlog: (b: LiveDetail) => void;
  patch: Patch;
}) {
  const [confirm, setConfirm] = useState(false);
  const can = blog.can.feature;
  const wait = notifyWait(blog);
  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className="text-sm">Placement and notifications</CardTitle>
        {!can && (
          <CardDescription>
            Changing these needs live.manage and news.feature.
          </CardDescription>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-start justify-between gap-3">
          <Label
            htmlFor="live-featured"
            className="flex-col items-start gap-0.5 font-normal"
          >
            Featured
            <span className="text-xs text-muted-foreground">
              In “Live now” on the news home and at the top of News in the
              app, while it runs.
            </span>
          </Label>
          <Switch
            id="live-featured"
            checked={blog.isFeatured}
            onCheckedChange={(v) =>
              void patch({ isFeatured: v }, v ? 'Featured.' : 'No longer featured.')
            }
            disabled={!can || blog.status === 'ENDED'}
          />
        </div>
        <div className="flex items-start justify-between gap-3">
          <Label
            htmlFor="live-notify"
            className="flex-col items-start gap-0.5 font-normal"
          >
            Notify when it goes live
            <span className="text-xs text-muted-foreground">
              {blog.publishedAt
                ? 'It has gone live already. Use Send notification now for news readers should know.'
                : 'App readers with breaking alerts on get “Live now” and the headline when it starts.'}
            </span>
          </Label>
          <Switch
            id="live-notify"
            checked={blog.notifyOnLive}
            onCheckedChange={(v) => void patch({ notifyOnLive: v })}
            disabled={!can || !!blog.publishedAt}
          />
        </div>
        {can && blog.isRunning && (
          <div className="space-y-1">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setConfirm(true)}
              disabled={!!wait}
            >
              <BellRing /> Send notification now
            </Button>
            <p className="text-xs text-muted-foreground">
              {wait
                ? `One an hour at most: the next can go from ${wait}.`
                : 'The headline, to app readers with breaking alerts on. To send one update, use its menu in the timeline.'}
            </p>
          </div>
        )}
        {blog.notifications.length > 0 && (
          <div className="space-y-2">
            <p className="text-xs font-medium text-muted-foreground">
              Recent notifications
            </p>
            <ul className="space-y-2">
              {blog.notifications.map((n) => (
                <li key={n.id} className="rounded-md border px-2.5 py-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{n.title}</span>
                    <Badge variant="outline" className="h-4 shrink-0 px-1 text-[10px]">
                      {n.status.toLowerCase().replace(/_/g, ' ')}
                    </Badge>
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-muted-foreground">
                    {n.body}
                  </p>
                  <p className="mt-0.5 text-muted-foreground">
                    {formatDateTime(n.sentAt ?? n.createdAt)}
                    {n.recipients ? ` · ${n.recipients.toLocaleString('en-IN')} readers` : ''}
                    {n.note ? ` · ${n.note}` : ''}
                  </p>
                </li>
              ))}
            </ul>
          </div>
        )}
      </CardContent>
      <ConfirmDialog
        open={confirm}
        onOpenChange={setConfirm}
        title="Send a notification now?"
        description={
          <>
            <p>
              App readers with breaking alerts on get “Live now” with the
              headline:{' '}
              <span className="font-medium text-foreground">“{blog.title}”</span>
            </p>
            <p>A live blog sends one notification an hour at most.</p>
          </>
        }
        confirmLabel="Send notification"
        onConfirm={async () => {
          const next = await api<LiveDetail>(
            `staff/live-blogs/${blog.id}/notify`,
            { method: 'POST', body: {} },
          );
          onBlog(next);
          toast.success('The notification goes out within a minute.');
        }}
      />
    </Card>
  );
}

function SubjectCard({ blog, patch }: { blog: LiveDetail; patch: Patch }) {
  const categories = useCategories();
  const authors = useAuthors();
  const editable = blog.can.manage;
  const all = useMemo(() => categories.data ?? [], [categories.data]);
  const options = useMemo(
    () =>
      all
        .filter(
          (c) =>
            c.isActive ||
            c.id === blog.category?.id ||
            blog.topics.categoryIds.includes(c.id),
        )
        .map((c) => ({ id: c.id, label: categoryPath(c, all) }))
        .sort((a, b) => a.label.localeCompare(b.label)),
    [all, blog.category?.id, blog.topics.categoryIds],
  );
  const label = (id: string) =>
    options.find((o) => o.id === id)?.label ?? 'A removed category';
  const [tagText, setTagText] = useState('');
  const [tagQ, setTagQ] = useState('');
  useEffect(() => {
    const t = setTimeout(() => setTagQ(tagText.trim()), 250);
    return () => clearTimeout(t);
  }, [tagText]);
  const tags = useTags(tagQ);
  const tagHits = tagQ
    ? (tags.data ?? [])
        .filter((t) => !blog.topics.tagIds.includes(t.id))
        .slice(0, 6)
    : [];

  const setTopics = (next: { categoryIds?: string[]; tagIds?: string[] }) =>
    void patch({
      topics: {
        categoryIds: next.categoryIds ?? blog.topics.categoryIds,
        tagIds: next.tagIds ?? blog.topics.tagIds,
      },
    });

  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className="text-sm">Subject and byline</CardTitle>
        <CardDescription>
          While it runs, stories on its subject get an “Add to live blog”
          tick in their editor. Nothing is added by itself.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label>Category</Label>
          <Select
            value={blog.category?.id ?? 'none'}
            onValueChange={(v) =>
              void patch({ categoryId: v === 'none' ? null : v })
            }
            disabled={!editable}
          >
            <SelectTrigger className="w-full" aria-label="Category">
              <SelectValue placeholder="Choose a category" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">No category</SelectItem>
              {options.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">
            Needed to go live. Its subcategories count too.
          </p>
        </div>

        <div className="space-y-2">
          <Label>Stories from these too</Label>
          {(blog.topics.categoryIds.length > 0 || blog.topicTags.length > 0) && (
            <div className="flex flex-wrap gap-1.5">
              {blog.topics.categoryIds.map((id) => (
                <Badge key={id} variant="outline" className="gap-1 pr-1">
                  {label(id)}
                  {editable && (
                    <button
                      type="button"
                      onClick={() =>
                        setTopics({
                          categoryIds: blog.topics.categoryIds.filter((x) => x !== id),
                        })
                      }
                      className="rounded-sm p-0.5 hover:bg-foreground/10"
                      aria-label={`Remove ${label(id)}`}
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </Badge>
              ))}
              {blog.topicTags.map((t) => (
                <Badge key={t.id} variant="secondary" className="gap-1 pr-1">
                  #{t.name}
                  {editable && (
                    <button
                      type="button"
                      onClick={() =>
                        setTopics({
                          tagIds: blog.topics.tagIds.filter((x) => x !== t.id),
                        })
                      }
                      className="rounded-sm p-0.5 hover:bg-foreground/10"
                      aria-label={`Remove tag ${t.name}`}
                    >
                      <X className="size-3" />
                    </button>
                  )}
                </Badge>
              ))}
            </div>
          )}
          {editable && (
            <>
              <Select
                value=""
                onValueChange={(id) =>
                  id &&
                  !blog.topics.categoryIds.includes(id) &&
                  setTopics({ categoryIds: [...blog.topics.categoryIds, id] })
                }
              >
                <SelectTrigger className="w-full" aria-label="Add a category">
                  <SelectValue placeholder="Add a category" />
                </SelectTrigger>
                <SelectContent>
                  {options
                    .filter(
                      (o) =>
                        o.id !== blog.category?.id &&
                        !blog.topics.categoryIds.includes(o.id),
                    )
                    .map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.label}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              <div className="relative">
                <Input
                  value={tagText}
                  onChange={(e) => setTagText(e.target.value)}
                  placeholder="Add a tag, e.g. gold"
                  aria-label="Add a tag"
                  maxLength={60}
                />
                {tagHits.length > 0 && (
                  <ul className="absolute z-20 mt-1 w-full overflow-hidden rounded-md border bg-popover shadow-md">
                    {tagHits.map((t) => (
                      <li key={t.id}>
                        <button
                          type="button"
                          className="w-full px-3 py-1.5 text-left text-sm hover:bg-accent"
                          onClick={() => {
                            setTopics({ tagIds: [...blog.topics.tagIds, t.id] });
                            setTagText('');
                          }}
                        >
                          #{t.name}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </>
          )}
        </div>

        <div className="space-y-2">
          <Label>Byline</Label>
          <Select
            value={blog.author?.id ?? 'none'}
            onValueChange={(v) => void patch({ authorId: v === 'none' ? null : v })}
            disabled={!editable}
          >
            <SelectTrigger className="w-full" aria-label="Byline">
              <SelectValue placeholder="Choose a byline" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">No byline (StockVirtue Desk)</SelectItem>
              {(authors.data ?? [])
                .filter((a) => a.isActive || a.id === blog.author?.id)
                .map((a) => (
                  <SelectItem key={a.id} value={a.id}>
                    {a.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </div>
      </CardContent>
    </Card>
  );
}

function ImageCard({ blog, patch }: { blog: LiveDetail; patch: Patch }) {
  const [picking, setPicking] = useState(false);
  const [alt, setAlt] = useServerText(blog.featuredImageAlt);
  const editable = blog.can.manage;
  const img = blog.featuredImage;
  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className="text-sm">Picture</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {img ? (
          <div className="overflow-hidden rounded-lg border">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={img.variants[0]?.url ?? img.url}
              alt={blog.featuredImageAlt || img.alt}
              className="aspect-video w-full bg-muted object-cover"
            />
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">
            Shown at the top of the live blog, in search results and when it’s
            shared.
          </p>
        )}
        {editable && (
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => setPicking(true)}>
              <ImagePlus /> {img ? 'Change' : 'Choose picture'}
            </Button>
            {img && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() =>
                  void patch({ featuredImageId: null, featuredImageAlt: '' })
                }
              >
                Remove
              </Button>
            )}
          </div>
        )}
        {img && (
          <div className="space-y-2">
            <Label htmlFor="live-alt">Alt text</Label>
            <Input
              id="live-alt"
              value={alt}
              onChange={(e) => setAlt(e.target.value)}
              onBlur={() =>
                alt.trim() !== blog.featuredImageAlt &&
                void patch({ featuredImageAlt: alt.trim() })
              }
              placeholder={img.alt || 'What the picture shows'}
              maxLength={250}
              disabled={!editable}
            />
          </div>
        )}
      </CardContent>
      <MediaPicker
        open={picking}
        onOpenChange={setPicking}
        title="Live blog picture"
        onPick={(asset) =>
          void patch({
            featuredImageId: asset.id,
            featuredImageAlt: asset.alt ?? '',
          })
        }
      />
    </Card>
  );
}

function SearchCard({ blog, patch }: { blog: LiveDetail; patch: Patch }) {
  const editable = blog.can.manage;
  const [slug, setSlug] = useServerText(blog.slug);
  const [title, setTitle] = useServerText(blog.seo.title);
  const [description, setDescription] = useServerText(blog.seo.description);
  const locked = !!blog.publishedAt;
  const indexNote =
    blog.status === 'DRAFT' || blog.status === 'SCHEDULED'
      ? 'Not published yet.'
      : blog.seo.noIndex
        ? 'Hidden from search engines (switched on below).'
        : blog.wordCount < blog.minIndexWords
          ? `Search engines are asked to index it from ${blog.minIndexWords} words, as stories are. It has ${blog.wordCount}: keep posting.`
          : 'Search engines may index it. Every update gets its own link.';
  return (
    <Card className="gap-3">
      <CardHeader>
        <CardTitle className="text-sm">Search and sharing</CardTitle>
        <CardDescription
          className={cn(blog.indexable ? 'text-success' : undefined)}
        >
          {indexNote}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="space-y-2">
          <Label htmlFor="live-slug">Address</Label>
          {locked || !editable ? (
            <p className="flex items-center gap-1.5 text-sm break-all">
              {locked && (
                <Lock className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
              )}
              {blog.path}
            </p>
          ) : (
            <div className="flex gap-2">
              <Input
                id="live-slug"
                value={slug}
                onChange={(e) =>
                  setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-'))
                }
                maxLength={90}
              />
              <Button
                size="sm"
                variant="outline"
                onClick={() => void patch({ slug: slug.replace(/^-+|-+$/g, '') }, 'Address saved.')}
                disabled={slug === blog.slug || !slug.trim()}
              >
                Save
              </Button>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            {locked
              ? 'Fixed once it has been published. The headline can still change.'
              : '/news/live/… Fixed once it goes live.'}
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="live-seo-title">Search title</Label>
          <Input
            id="live-seo-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() =>
              title.trim() !== blog.seo.title &&
              void patch({ seo: { title: title.trim() } })
            }
            placeholder="The headline, with LIVE: while it runs"
            maxLength={120}
            disabled={!editable}
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="live-seo-description">Search description</Label>
          <Textarea
            id="live-seo-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            onBlur={() =>
              description.trim() !== blog.seo.description &&
              void patch({ seo: { description: description.trim() } })
            }
            placeholder="The summary"
            rows={3}
            maxLength={320}
            disabled={!editable}
            className="resize-none"
          />
        </div>
        <div className="flex items-start justify-between gap-3">
          <Label
            htmlFor="live-noindex"
            className="flex-col items-start gap-0.5 font-normal"
          >
            Hide from search engines
            <span className="text-xs text-muted-foreground">
              It stays open to readers, without ads.
            </span>
          </Label>
          <Switch
            id="live-noindex"
            checked={blog.seo.noIndex}
            onCheckedChange={(v) => void patch({ seo: { noIndex: v } })}
            disabled={!editable}
          />
        </div>
      </CardContent>
    </Card>
  );
}
