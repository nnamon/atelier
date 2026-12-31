const HTML =
  "a abbr acronym address area article aside audio b base bdi bdo big blockquote body br button canvas caption center cite code col " +
  "colgroup data datalist dd del details dfn dialog dir div dl dt em embed fieldset figcaption figure font footer form h1 h2 h3 h4 " +
  "h5 h6 head header hgroup hr html i iframe img input ins kbd label legend li link main map mark marquee menu meta meter nav nobr " +
  "noscript object ol optgroup option output p param picture pre progress q rp rt ruby s samp script search section select slot " +
  "small source span strike strong style sub summary sup svg table tbody td template textarea tfoot th thead time title tr track tt " +
  "u ul var video wbr";
const SVG =
  "animate animatemotion animatetransform circle clippath defs desc ellipse feblend fecolormatrix fecomponenttransfer fecomposite " +
  "feconvolvematrix fediffuselighting fedisplacementmap fedistantlight fedropshadow feflood fefunca fefuncb fefuncg fefuncr " +
  "fegaussianblur feimage femerge femergenode femorphology feoffset fepointlight fespecularlighting fespotlight fetile feturbulence " +
  "filter foreignobject g image line lineargradient marker mask metadata mpath path pattern polygon polyline radialgradient rect set " +
  "stop switch symbol text textpath tspan use view";
const MATHML =
  "annotation annotation-xml maction math menclose merror mfenced mfrac mi mmultiscripts mn mo mover mpadded mphantom mprescripts " +
  "mroot mrow ms mspace msqrt mstyle msub msubsup msup mtable mtd mtext mtr munder munderover none semantics";

const NAMES = new Set(`${HTML} ${SVG} ${MATHML}`.split(" "));

/** Whether browsers know a tag. They drop others without a word, such as `<id>` in "/items/<id>" or `<int>` in "vector<int>". */
export const isHtmlTag = (name: string): boolean => NAMES.has(name.toLowerCase());
