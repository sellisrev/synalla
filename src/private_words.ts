// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Word lists for the check on private values (private_values.ts), in English, German and French. Every word is
// written folded: lower case, no accents, ae/oe/ue and umlauts as a/o/u, sharp s as ss.

/** ä, ae and a become one spelling (also ö, ü), on both sides of every comparison: "ue" in "rue" and "blue" too. */
export const collapse = (s: string): string => s.replace(/([aou])e/g, '$1');
const set = (s: string): ReadonlySet<string> => new Set(s.split(/\s+/).filter(Boolean).map(collapse));

/** First names and surnames that are also everyday words, months, trades, nationalities or cities. */
export const ALSO_WORDS = set(`
  rose mark may april june august summer autumn winter spring joy hope faith grace will bill art max min pat rob sue gene drew chase chance dawn eve
  frank grant jack jay ray guy dean earl duke prince king knight bishop pope page baker cook carter cooper mason miller smith taylor turner walker
  hunter fisher fischer butler porter potter shepherd archer gardener gardner farmer forester brewer barber butcher carpenter weaver driver sailor
  brown black white green grey gray gold silver blue red rusty amber ruby pearl jade opal iris lily daisy violet ivy heather hazel holly olive
  ginger basil sage rosemary poppy clover fern willow ash birch oak rowan forest woods wood field fields hill hills brook brooks lake rivers river
  stone rock cliff glen dale marsh moor heath lane street church bell ball banks bank bush price rich young old long short strong sharp swift wise
  noble moody savage gentle best love lovely day knight night noon star sterling sunny skye stormy rain snow frost major minor sergeant buck bird
  robin wren martin swan crane finch hawk drake fox wolf lamb bull pike fish crab bass ham bacon rice berry cherry peach plum apple bean pepper
  curry salt angel christian norman german french english scott welsh holland england ireland france poland israel jordan india china chad kenya
  georgia virginia carolina dakota montana austin dallas houston denver phoenix lincoln washington madison jackson charlotte sydney melbourne perth
  london york chester bath reading derby lancaster kent essex sussex paris berlin wien vienna graz linz salzburg innsbruck bregenz villach wels
  steyr hamburg bremen essen worms trier ulm koln cologne bonn frankfurt hannover hanover dresden leipzig munchen munich nurnberg augsburg
  regensburg passau landau speyer kassel siegen hagen herne minden bern basel zurich genf geneva lausanne luzern lyon lille nancy nice nantes
  tours metz brest caen rennes orleans troyes valence vienne florence siena roma rome milan verona vero lisbon lissabon madrid barcelona valencia
  dublin cork galway belfast oslo prag prague budapest warsaw moscow athens boston chelsea brooklyn bronx savannah cheyenne
  bauer koch schmied schmidt backer becker metzger fleischer muller zimmermann schreiner tischler maurer maler schlosser weber schneider schuster
  schafer hirt jager forster gartner gerber kellner wirt richter schulze schultheiss vogt meier hofmann kaufmann kramer wagner sattler binder
  konig kaiser herzog graf furst ritter junker papst bischof abt pfarrer engel teufel gott wolf fuchs lowe bar hase haas hahn vogel falk adler
  sperling fink specht habicht storch krahe rabe lamm kalb ochs stier ross pferd hund katz maus frosch krebs hecht karpf biene kafer stein berg
  thal tal bach see wald busch baum linde eiche birke tanne ast zweig blatt blum blume rosen lilie nelke apfel birne kirsch nuss korn weizen
  gerste hafer brot kuchen zucker honig salz pfeffer klein gross lang kurz dick dunn schnell stark schon jung alt neu neumann schwarz weiss
  braun rot roth grun grau blau gold silber eisen stahl kupfer sommer winter herbst fruhling lenz sonntag montag freitag samstag marz mai juni
  morgen abend nacht tag stern sonne mond sturm regen schnee reif frost feuer brand kohl kraut ruben bohne erbs reis hammer nagel beil keil
  schild speer degen pfeil bogen beck brunner burger hof hofer huber haus hauser kirchner glock kreuz ernst frei froh lieb liebe treu friede
  heil heiland selig christ heide franz hans horst wiese acker feld gras moos torf sand lehm kern kunst gut reich arm
  petit petite grand grande gros legrand leblanc lebrun lenoir blanc blanche noir brun roux rousseau vert boulanger berger bergere marchand
  meunier fournier charpentier tailleur tisserand chevalier roi reine leroy prince comte duc abbe moine pape moulin fontaine riviere lac mer
  montagne vallee bois foret chene chataigne pin pins pommier poirier prune cerise fraise olive orange citron violette marguerite capucine
  jacinthe hortense clemence prudence constance victoire gloire aurore aube avril juillet dimanche noel pascal parfait bon bonne beau belle
  joli jolie juste clair claire colombe merle corbeau faucon renard loup agneau chevre cheval lion rayon soleil lune etoile neige pluie vent
  pierre roche rocher sable terre ciel paix joie espoir ange saint sainte clement constant severe modeste desire aime amour marin martial
  mars val dupont pont porte maison chateau ferme jardin rue place marche prix loi foi vie fort faible gay gentil sage lesage vaillant
  jan ben kim ken don dan ron sam tim tom ted ned nick dick rod rich wes wade bob bo jo li le la an en al ed hal lee lin ling sun son song hope
  melody harmony carol dolly penny buddy buster sandy candy mandy cliff clay miles pierce skip chip rusty randy bonny merry gay glad jolly
  mercedes porsche ford bentley austin royce tesla ferrari diesel bosch siemens dyson aldi hofer lidl spar billa penny
  era alma nova luna stella viola aria sol paz luz mar rio leo gemini taurus eden zion asia europa alba bianca chiara
  tilleul tilleuls marronnier marronniers platane platanes peuplier peupliers acacia acacias lilas roses regenbogen sonnenschein rainbow sunshine`);

/** Those of them that are places: "Berlin's parks" says nothing about a person called Berlin. */
export const PLACES = set(`holland england ireland france poland israel jordan india china chad kenya georgia virginia carolina dakota montana austin dallas houston denver phoenix lincoln
  washington madison jackson charlotte sydney melbourne perth london york chester bath reading derby lancaster kent essex sussex paris berlin wien vienna graz linz salzburg innsbruck
  hamburg bremen essen worms trier ulm koln cologne bonn frankfurt hannover hanover dresden leipzig munchen munich nurnberg augsburg regensburg passau bern basel zurich genf geneva
  lausanne luzern lyon lille nancy nice nantes tours metz brest rennes orleans florence siena roma rome milan verona lisbon madrid barcelona valencia dublin cork galway belfast oslo
  prag prague budapest warsaw moscow athens boston chelsea brooklyn savannah europa asia rio`);

/** Lower-case names and small words around a name. */
export const PARTICLES = set('de du des del della di da do dos la le les el al van von vom zu zur zum der den dem ter ten und and et y bin ibn mac mc o d l st sankt jr sr dr mr mrs ms herr frau mme');

/** A word just before a name that says a person follows, whatever the case of the name. */
export const CALLED = set('called named heisst heissen namens nennt genannt appelle appelles nomme nommee prenomme prenom vorname nachname surname firstname lastname name nom');
/** A family word or title just before a capitalised name. */
export const PERSON_BEFORE = set(`daughter son child kid girl boy baby toddler wife husband partner spouse mother father mum mom mama papa dad brother sister twin twins niece nephew
  cousin aunt uncle grandma grandpa granny nan godson goddaughter stepson stepdaughter family familie famille mr mrs ms miss mister dr herr herrn frau mme mlle monsieur madame mademoiselle
  tochter sohn kind madchen bub junge kleine kleiner kleinen mann bruder schwester mutter vater oma opa enkel enkelin neffe nichte tante onkel
  fille fils enfant bebe femme mari frere soeur mere pere grand-mere cousine neveu tante oncle petite petit hi hello dear hallo liebe lieber bonjour chere cher
  little eldest youngest oldest alteste jungste ainee aine cadette cadet`);
/** A verb or word just after a capitalised name that says it is a person. */
export const PERSON_AFTER = set(`loves likes wants hates enjoys prefers starts started attends goes went learns learned knows reads speaks says said thinks needs has turns turned plays misses cannot
  liebt mag mochte will geht ging lernt kann kennt liest spricht sagt denkt braucht hat wird wurde spielt kommt besucht beginnt fangt freut schlaft isst
  aime adore veut va apprend sait lit parle dit pense joue commence entre rentre prefere mange dort family familie and's`);
export const AFTER_PICKUP = set('picking pick picked collect collecting meet abholen hole holen chercher recuperer drop dropping bring bringing take taking');
/** What one does with a person: ask Art, text Jo. */
export const ADDRESSED = set('ask asking tell telling text texting ring email frag fragen demande demander appelle appeler');
export const YEARS = set('years year yrs yo y jahre jahr jahrige ans an and und et months monate mois now jetzt');
export const SIGN_OFF = set('regards best thanks thank you cheers love yours sincerely gruss grusse grussen mfg lg vg danke cordialement merci bises bisous amicalement');

/** Street words and their usual short forms. */
export const STREET_TYPES: readonly (readonly string[])[] = [
  ['strasse', 'str'], ['street', 'st'], ['road', 'rd'], ['avenue', 'ave', 'av'], ['boulevard', 'bd', 'blvd', 'boul'], ['lane', 'ln'], ['drive', 'dr'], ['place', 'pl'],
  ['platz', 'pl'], ['square', 'sq'], ['gasse', 'g'], ['court', 'ct'], ['terrace', 'ter', 'terr'], ['crescent', 'cres'], ['close', 'cl'], ['gardens', 'gdns'], ['weg', 'wg'], ['allee'],
  ['rue', 'r'], ['chemin', 'ch'], ['impasse', 'imp'], ['quai'], ['ring'], ['gurtel'], ['kai'], ['ufer'], ['hof'], ['way'], ['row'], ['parade'], ['route', 'rte'], ['passage'],
];
/** Street names (without their street word) found in many towns, or shopping streets everybody writes about. */
export const COMMON_STREETS = set(`main high church park station school mill market queen queens king kings victoria london oak elm maple pine cedar washington lake hill first second third
  1st 2nd 3rd 4th 5th 6th fifth fourth sixth broadway oxford regent bond baker carnaby grafton oconnell princes henry union broad front water center centre north south east west spring bridge
  haupt bahnhof kirch kirchen schul dorf garten berg linden ring markt post wald feld wiesen blumen rosen goethe schiller mozart beethoven bach jahn friedrich berliner wiener hamburger
  mariahilfer karntner graben landstrasser favoritner neubau zeil schildergasse schilder hohe maximilian konigs leopold kurfursten kurfurstendamm friedrichs niederdorf spitalgasse
  delagare gare deleglise eglise principale grande grandrue delamairie mairie delapaix derivoli rivoli deschampselysees champselysees delarepublique republique victorhugo jeanjaures delaliberte
  desecoles delecole pasteur saintmichel sainthonore dufaubourgsainthonore haussmann delopera dumarche nationale neuve`);
/** Parts of an address that are not the street. */
export const UNIT_WORDS = set('flat apt apartment unit suite floor fl top stiege stock tur door haus house block building bldg appartement appt etage esc bat batiment porte c co bis nr no number nummer hausnummer num numero wohnung');
export const NUMBER_WORDS = set('nr no number nummer hausnummer num numero n');

/** Words about a school that do not say which one. */
export const SCHOOL_WORDS = set(`volksschule vs schule schulen volkssch grundsch gs ec school schools primary elementary junior senior high secondary middle grundschule gymnasium kindergarten kita krippe hort mittelschule hauptschule
  realschule gesamtschule oberschule nms ms ahs hak htl bg brg ecole maternelle elementaire primaire college lycee creche nursery preschool playschool academy national infant infants boys girls
  creche campus klasse class grade montessori waldorf steiner international bilingual bilingue community catholic public private privat private prive privee`);
export const SAINT = set('st saint sainte ste sankt');
const SCHOOL_FILLER = set('de du des la le les l der die das den dem of the and und et in im am an zu a s');
export const schoolGeneric = (w: string): boolean => SCHOOL_WORDS.has(w) || SCHOOL_FILLER.has(w) || SAINT.has(w) || w.length < 2;
