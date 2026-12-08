"""Build the small 'stage' display face: Archivo pinned (or narrowed) to the stage tokens, subset to
the characters headings use. usage: python -I make_stage_font.py <src.ttf> <out.woff2> "wght=680,wdth=118"

The committed stage cuts in public/fonts were built from the upstream
github.com/google/fonts ofl/archivo/Archivo[wdth,wght].ttf, from web/:

  python -I scripts/fonts/make_stage_font.py Archivo[wdth,wght].ttf public/fonts/archivo-stage1.v1.woff2 "wght=680,wdth=118"
  python -I scripts/fonts/make_stage_font.py Archivo[wdth,wght].ttf public/fonts/archivo-stage2.v1.woff2 "wght=660,wdth=112"

A rebuilt file that changes gets a new version suffix (.v2): /fonts/* is
served as immutable for a year (next.config.mjs). The Arial fallback
overrides for these faces live beside their @font-face rules in
src/app/(public)/public.css (computed with scripts/fonts/fallback-metrics.mjs).
"""
import sys, os, site
sys.path.append(site.getusersitepackages())
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset

src, out, axes_spec = sys.argv[1], sys.argv[2], sys.argv[3]
limits = {}
for part in axes_spec.split(','):
    tag, rng = part.split('=')
    limits[tag] = tuple(float(v) for v in rng.split(':')) if ':' in rng else float(rng)
U = (list(range(0x20, 0x7F)) + [0xA0, 0xB7, 0xD7, 0x2013, 0x2014, 0x2018, 0x2019, 0x201C, 0x201D, 0x2026, 0x20B9, 0x2212])
f = TTFont(src, lazy=False)
opts = subset.Options(); opts.flavor = 'woff2'
opts.layout_features = ['kern', 'liga', 'calt', 'tnum', 'lnum', 'case']
opts.name_IDs = [0, 1, 2, 3, 4, 5, 6]; opts.notdef_outline = True; opts.hinting = False
opts.drop_tables += ['DSIG']
s = subset.Subsetter(opts); s.populate(unicodes=U); s.subset(f)
f = instancer.instantiateVariableFont(f, limits)
f.flavor = 'woff2'; f.save(out)
g = TTFont(out)
print(os.path.basename(out), f'{os.path.getsize(out)/1024:.1f} KB', 'glyphs', len(g.getGlyphOrder()),
      'axes', [(a.axisTag, a.minValue, a.maxValue) for a in g['fvar'].axes] if 'fvar' in g else 'static',
      'rupee', 0x20B9 in g.getBestCmap(), 'rsquo', 0x2019 in g.getBestCmap())
