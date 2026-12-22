// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Word lists for the check on private values (private_values.ts), in English, German and French. Every word is
// written folded: lower case, no accents, ae/oe/ue and umlauts as a/o/u, sharp s as ss.

import { COUNTED_WORDS } from './private_common.ts';

/** ä, ae and a become one spelling (also ö, ü), on both sides of every comparison: "ue" in "rue" and "blue" too. */
export const collapse = (s: string): string => s.replace(/([aou])e/g, '$1');
const set = (s: string): ReadonlySet<string> => new Set(s.split(/\s+/).filter(Boolean).map(collapse));

/**
 * Words that are written with a capital in ordinary use too: months, days, places, well-known companies. A name among
 * them counts only with words around it that show a person.
 */
export const FIXED = set(`
  january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday
  spring summer autumn winter easter christmas noel paques
  janvier fevrier mars avril mai juin juillet aout septembre octobre novembre decembre lundi mardi mercredi jeudi vendredi samedi dimanche
  januar janner jan februar feber marz juni juli oktober dezember montag dienstag mittwoch donnerstag freitag samstag sonntag fruhling sommer herbst ostern weihnachten
  holland england ireland france poland israel jordan india china chad kenya georgia virginia carolina dakota montana austin dallas houston denver phoenix lincoln
  washington madison jackson charlotte sydney melbourne perth london york chester bath reading derby lancaster kent essex sussex paris berlin wien vienna graz linz salzburg innsbruck
  hamburg bremen essen worms trier ulm koln cologne bonn frankfurt hannover hanover dresden leipzig munchen munich nurnberg augsburg regensburg passau bern basel zurich genf geneva
  lausanne luzern lyon lille nancy nice nantes tours metz brest rennes orleans florence siena roma rome milan verona lisbon madrid barcelona valencia dublin cork galway belfast oslo
  prag prague budapest warsaw moscow athens boston chelsea brooklyn savannah europa asia rio steyr wels villach bregenz kassel siegen hagen speyer landau caen troyes valence vienne sofia
  odessa victoria adelaide lourdes namur liege bruges gent ghent luxembourg quebec montreal toronto vancouver ottawa halifax
  wiener berliner hamburger frankfurter nurnberger salzburger schweizer deutsch deutsche bayer british american austrian european irish canadian australian indian swiss kiel
  miele otto renault porsche mercedes ford bentley royce tesla ferrari bosch siemens dyson aldi hofer lidl spar billa penny claude alexa siri google amazon apple orange
`);
/** The same for German text, where every noun has a capital. */
export const NOUNS = set(`
  bauer koch schmied schmidt backer becker metzger fleischer muller zimmermann schreiner tischler maurer maler schlosser weber schneider schuster schafer hirt jager forster fischer
  gartner gerber kellner wirt richter schulze vogt meier hofmann kaufmann kramer wagner sattler binder bucher buch lehrer arzt pfarrer burger brunner berger huber
  konig kaiser herzog graf furst ritter junker papst bischof abt engel teufel gott wolf fuchs lowe hase haas hahn vogel falk adler sperling fink specht habicht storch krahe rabe
  lamm kalb ochs stier ross pferd hund katz katze maus frosch krebs hecht karpf biene kafer stein berg thal tal bach see wald busch baum linde eiche birke tanne ast zweig blatt blum
  blume rosen rose lilie nelke apfel birne kirsch nuss korn weizen gerste hafer brot kuchen zucker honig salz pfeffer weg zeit freund platz bild stock gluck kind kraft haus hauser
  garten park bank post tor turm tisch stuhl fenster dach keller wand feld wiese acker moos torf sand lehm kern kunst morgen abend nacht tag stern sonne mond sturm regen schnee reif
  frost feuer brand kohl kraut bohne erbse reis hammer nagel beil keil schild speer degen pfeil bogen beck hof kirche kirchner glocke kreuz friede heil heiland christ heide freude
  hoffnung mut stolz ruhe spiel ball licht luft wasser fluss meer insel land stadt dorf strasse markt laden schule klasse lied ton stimme wort satz seite blau gelb gold silber eisen
  stahl kupfer glas holz papier leder wolle seide hut rock schuh hand fuss kopf herz auge ohr mund nase haar bein arm bruder schwester vater mutter mann frau junge madchen familie
  strauss kranz zahn zoll kessel krug pfau teich rad riegel tur weide eis trost wache speck kase neubau altbau schloss burg brunnen quelle kissen kasten topf pfanne becher gabel loffel messer
  arbeit woche monat jahr stunde minute preis geld rechnung brief karte schlussel ordnung angebot auftrag termin anfang ende
`);


const COMMON = set(`${COUNTED_WORDS}
  hope faith grace joy will mark art bill rob sue drew chase chance dawn eve grant jay guy dean earl duke prince king knight bishop pope page baker cook carter cooper
  mason miller smith taylor turner walker hunter fisher butler porter potter shepherd archer gardener gardner farmer brewer barber butcher carpenter weaver driver sailor harper piper
  brown black white green grey gray blue red rusty amber ruby pearl jade opal iris lily daisy violet ivy heather hazel holly olive ginger basil sage rosemary poppy clover fern willow
  ash birch oak rowan forest woods wood fields hill hills brook brooks lake rivers river stone rock cliff glen dale marsh moor heath lane church bell banks bush price young long short
  strong sharp swift wise noble moody savage gentle best love lovely day night noon star sterling sunny sky skye stormy rain snow major minor sergeant buck bird robin wren martin swan
  crane finch hawk drake fox lamb bull pike fish crab bass ham bacon rice berry cherry peach plum bean pepper curry salt angel christian norman german french english scott welsh melody
  harmony carol dolly buddy buster sandy candy cliff clay miles pierce skip chip merry gay glad jolly nova aria sol paz luz mar gemini alba penny max min 
  little case close park hall house garden key post quick small power cross read rich old summers winters parks reed rush wells ward webb west east north south fair field gates gold lord
  marsh nurse parsons pound power quill rivers rook sadler shore speed spear steel summit temple tower town trout vale vine wall ware waters wheat wheeler winner wright bright child
  ale barn bond boot bond bough bowman brand bridge brush bucks burn camp cash chandler chapel coffin cotton counts cross dance dear dell dodge fairy falls fleet flood flower flowers
  foot fry gale gill golden good goodman grove hand hardy hart hawkins head hood horn hurst joiner kettle keys leaf lemon light lock love march mead mercer merchant money monk moss
  nail north oakes pack palmer payne peel penny pitt plant plum pool powers proctor pry rains ranger rose sales sanders seal sharpe silver singer skinner slate snell sparks spencer
  spicer springs squire stamp stern street style swain sweet tanner teller thorn tiller trout tucker usher vane walls warden waterman weeks whale wild wilde winter wolfe worth yard
  tiger lucky happy crystal destiny trinity heaven princess honey sugar coco ella come dodo mills glass booth cole bridges stones sands buckle nash kiss beer bloom fuller mallet hoover victor
  bonnet colin bouvier couturier potier bouquet buisson doux gilet carre fleur fleurs ambre papillon papillons etoiles rau kuhn teuer durr wirbelwind schmetterling marienkafer pusteblume zwerg zwerge
  le la les un une des du de au aux et ou mais donc car ni que qui quoi dont dans sur sous avec sans pour par chez vers entre apres avant pendant depuis jusque comme si quand lorsque
  petit petite grand grande gros grosse blanc blanche noir noire roux rousse vert verte rouge jaune gris brun brune bleu boulanger berger bergere marchand marchande meunier fournier
  charpentier tailleur tisserand chevalier roi reine comte duc abbe moine pape moulin fontaine riviere lac mer montagne vallee bois foret chene chataigne pin pins pommier poirier prune
  cerise fraise citron violette marguerite capucine jacinthe hortense clemence prudence constance victoire gloire aurore aube parfait bon bonne beau belle joli jolie juste clair claire
  colombe merle merles corbeau faucon renard loup agneau chevre cheval lion lionne rayon soleil lune etoile neige pluie vent pierre roche rocher sable terre ciel paix joie espoir ange
  saint sainte clement constant severe modeste desire aime amour marin martial val pont porte maison chateau ferme jardin rue place marche prix loi foi vie fort faible gentil sage
  vaillant voisin voisine parent parents roman romans page pages leger legere boucher printemps ete automne hiver cote cotes livre livres lettre lettres ecole eleve eleves francais
  francaise musique village centre ville villes notre dame natation piscine olivier oliviers glycine glycines tilleul tilleuls marronnier marronniers platane platanes peuplier peupliers
  acacia acacias lilas roses genet genets cerisier cerisiers tanneur tanneurs homme hommes femme femmes jeune jeunes vieux vieille fille filles fils garcon garcons enfant enfants frere
  soeur pere mere oncle tante cousin cousine ami amie amis gens monde jour jours soir soiree matin midi nuit semaine mois annee heure heures minute temps travail fete anniversaire
  cadeau repas pain lait eau vin fromage gateau pomme poire table chaise lit chambre cuisine fenetre mur toit sol cle cles voiture velo train bus avion route chemin pied main tete
  coeur oeil yeux nez bouche bras jambe dos merci bonjour salut oui non tres bien mal plus moins aussi encore toujours jamais souvent parfois ici tout tous toute rien quelque chose
  faire dire voir venir aller prendre mettre donner parler lire ecrire jean lens gens lois ors art arts
  und oder aber wenn weil dass nicht auch noch schon sehr gut klein kleine kleiner gross grosse grosser lang lange langer kurz dick dunn schnell stark schon jung alt neu neue neuer
  schwarz weiss braun rot grun grau ernst frei froh lieb liebe treu selig heiss kalt warm sauer suss reich arm hart weich leicht schwer hell dunkel fromm klug bunt
  brucke deich hugel ufer hafen damm wiesen felder jasper pine pines tall cedar cedars maples elm elms orchard ridge
  lowenzahn sonnenblume sonnenschein regenbogen rainbow sunshine sunflower dandelion daycare ladybird caterpillar
`);
/** Ordinary words in lower case. With a capital inside a sentence ("I met Grace") such a word is most likely a name. */
export const isCommon = (w: string): boolean => COMMON.has(w) || FIXED.has(w) || NOUNS.has(w);

/** A name followed by s that is itself another name or a word: not the genitive of the shorter one. */
export const NAME_WITH_S = set(`lucas lukas jonas nicolas niklas nicholas andreas elias tobias mathias matthias thomas james agnes ines hans lars alexis charles georges jules jacques yves chris
  dennis louis lois philips jeans lens this gens klaus claus boris doris iris janis joris marcus markus marius morris otis silas travis curtis davis harris lewis evans jones williams
  jacobs edwards roberts richards peters phillips simons stevens daniels collins hughes rhys tess jess bess ross russ gus`);

/** "ein Pfau", "un colin": never before a name, not even in dialect. */
export const INDEFINITE = set('a an un une ein eine einen einem einer eines kein keine keinen');
/** Before a noun, never before a name (outside dialect): "a rose", "der Koch", "les tilleuls". */
export const ARTICLES = set('a an the this that these those some any every each no un une le la les l des du au aux ce cette ces cet der die das den dem des ein eine einen einem einer eines kein keine dieser diese dieses jeder jede jedes beim im am zum zur vom ins ans');

/** Lower-case names and small words around a name. */
export const PARTICLES = set('de du des del della di da do dos la le les el al van von vom zu zur zum der den dem ter ten und and et y bin ibn mac mc o d l st sankt jr sr dr mr mrs ms herr frau mme');

/** A word just before a name that says a person follows, whatever the case of the name. */
export const CALLED = set('klingel turschild doorbell sonnette called named heisst heissen namens nennt genannt appelle appelles nomme nommee prenomme prenom vorname nachname surname firstname lastname name nom');
/** A family word or title just before a capitalised name. */
export const PERSON_BEFORE = set(`daughter son child kid girl boy baby toddler wife husband partner spouse mother father mum mom mama papa dad brother sister twin twins niece nephew
  cousin aunt uncle grandma grandpa granny nan godson goddaughter stepson stepdaughter family familie famille mr mrs ms miss mister dr herr herrn frau mme mlle monsieur madame mademoiselle
  tochter sohn kind madchen bub junge jungster altester mann bruder schwester mutter vater oma opa enkel enkelin neffe nichte tante onkel
  fille fils enfant bebe femme mari frere soeur mere pere grand-mere cousine neveu tante oncle
  fam hr fr eldest youngest oldest alteste jungste ainee aine cadette cadet`);
/** Greetings: a person follows, unless it is a day, a month or a town. */
export const GREETING = set('hi hello dear hallo liebe lieber bonjour chere cher salut');
/** A verb or word just after a capitalised name that says it is a person. */
export const PERSON_AFTER = set(`loves likes wants hates enjoys prefers attends learns learned knows reads speaks thinks plays misses sleeps eats asks told asked
  liebt mag mochte lernt kennt liest spricht denkt spielt besucht freut schlaft isst fragt bekommt schreibt malt singt
  aime adore veut apprend sait lit parle pense joue prefere mange dort ecrit dessine chante family familie famille`);
/** Common first names: before an everyday word they make it a surname ("Anna Koch"). */
export const FIRST_NAMES = set(`anna emma lea mia lena laura julia lisa sarah sara marie sophie sofia maria eva clara klara ida ella hannah hanna johanna katharina kathrin katrin petra sabine claudia
  monika andrea birgit ursula elisabeth eva martina nicole stefanie christina christine karin susanne ulrike barbara elena nina theresa magdalena paula amelie charlotte alice camille chloe manon ines
  jeanne louise juliette isabelle nathalie catherine sylvie valerie sandrine emily olivia amelia isla sophia jessica jennifer ashley megan kate katie lucy ellen susan linda karen nancy helen
  jonas lukas lucas felix paul leon elias noah finn ben luis luca david simon tobias thomas michael stefan andreas peter hans klaus wolfgang jurgen christian martin markus alexander daniel
  sebastian matthias philipp fabian jan tim tom sam georg josef franz johann karl anton jakob max moritz oskar emil theo hugo louis arthur jules gabriel raphael nathan antoine nicolas julien
  pierre jacques michel philippe francois alain laurent olivier vincent james john robert william george henry jack oliver harry charlie joseph edward richard charles matthew andrew joshua
  ryan kevin brian eric steven kenneth patrick sean liam adam alex chris nick serge`);
/** Verbs that also follow a thing, a month or a city; they show a person only after a word that is none of those. */
export const PERSON_AFTER_LOOSE = set(`starts started goes went says said turned comes came gets
  geht ging sagt kommt kam beginnt fangt va dit entre rentre commence vient`);
export const AFTER_PICKUP = set('picking pick picked collect collecting meet abholen hole holen chercher recuperer drop dropping bring bringing take taking');
/** What one does with a person: ask Art, text Jo. */
export const ADDRESSED = set('ask asking tell telling text texting ring email frag fragen demande demander appelle appeler');
/** Belongings and relatives after a German genitive ("Merles Geburtstag"). */
export const OWNED = set('geburtstag schule hund katze fahrrad zimmer lehrerin lehrer klasse freund freundin freunde party oma opa mutter vater mama papa bruder schwester tasche jacke handy nummer adresse kindergarten sachen termin');
export const YEARS = set('years year yrs yo y jahre jahr jahrige ans an and und et months monate mois now jetzt');
export const SIGN_OFF = set('regards best thanks thank you cheers love yours sincerely gruss grusse grussen mfg lg vg danke cordialement merci bises bisous amicalement');

/** Street words and their usual short forms. */
export const STREET_TYPES: readonly (readonly string[])[] = [
  ['strasse', 'str', 'strs'], ['street', 'st'], ['road', 'rd'], ['avenue', 'ave', 'av'], ['boulevard', 'bd', 'blvd', 'boul'], ['lane', 'ln'], ['drive', 'dr'], ['place', 'pl'],
  ['platz', 'pl'], ['square', 'sq'], ['gasse', 'g'], ['court', 'ct'], ['terrace', 'ter', 'terr'], ['crescent', 'cres'], ['close', 'cl'], ['gardens', 'gdns'], ['weg', 'wg', 'w'], ['view', 'vw'], ['park', 'pk'], ['grove', 'gr'], ['parkway', 'pkwy'], ['circle', 'cir'], ['highway', 'hwy'], ['allee', 'all'],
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
export const UNIT_WORDS = set('flat app bte boite room apt apartment unit suite floor fl top stiege stock tur door haus house block building bldg appartement appt etage esc bat batiment porte c co bis nr no number nummer hausnummer num numero wohnung');
/** Words inside a street name and their short forms. */
export const INNER_FORMS: readonly (readonly string[])[] = [
  ['vieux', 'vx'], ['vieille', 'vlle'], ['grand', 'gd'], ['grande', 'gde'], ['petit', 'pt'],
  ['saint', 'st'], ['sainte', 'ste'], ['sankt', 'st'], ['general', 'gal', 'gen'], ['doctor', 'dr'], ['docteur', 'dr'], ['doktor', 'dr'], ['marechal', 'mal'], ['president', 'pdt', 'pres'],
  ['professor', 'prof'], ['professeur', 'pr'], ['north', 'n'], ['south', 's'], ['east', 'e'], ['west', 'w'], ['faubourg', 'fbg', 'fg'], ['mount', 'mt'], ['fort', 'ft'],
];
/** Titles and compass points people leave out. */
export const INNER_OPTIONAL = set('general gal dr doctor docteur doktor prof professor n s e w north south east west');
/** After a number, these say it counts or dates something, so it is no house number. */
export const COUNTED_AFTER = set(`tonight today tomorrow heute morgen uhr h am pm heures heure hrs hours hour minutes minute minuten min mins sec seconds days day tage tag jours weeks woche wochen semaines months monate mois years jahre ans
  euro euros eur usd chf gbp dollars pounds pfund franken km m meter metres meters metre miles mile kg people personen personnes kids kinder enfants places platze times mal fois percent prozent
  january february march april may june july august september october november december januar janner februar marz mai juni juli oktober dezember
  janvier fevrier mars avril juin juillet aout septembre octobre novembre decembre jan feb mar apr jun jul aug sep sept oct okt nov dec dez`);
export const MONTHS = set(`january february march april may june july august september october november december januar janner februar marz mai juni juli oktober dezember
  janvier fevrier mars avril juin juillet aout septembre octobre novembre decembre jan feb mar apr jun jul aug sep sept oct okt nov dec dez`);
export const FLOOR_AFTER = set('floor stock og etage stiege top tur st nd rd th e er eme ieme ter ten');
export const NUMBER_WORDS = set('nr no number nummer hausnummer num numero n');

/** Words about a school that do not say which one. */
export const SCHOOL_WORDS = set(`communale communal municipale ec elem volksschule vs schule schulen volkssch grundsch gs ec school schools primary elementary junior senior high scoil secondary middle grundschule gymnasium kindergarten kita krippe hort mittelschule hauptschule
  realschule gesamtschule oberschule nms ms ahs hak htl bg brg ecole maternelle elementaire primaire college lycee creche nursery preschool playschool academy national infant infants boys girls
  primarschule primar sekundarschule sekundar kantonsschule kanti bezirksschule tagesschule oberstufe oberstufenzentrum orientierungsschule schulhaus schulhauses schulhauser schulgebaude schulzentrum schulcampus bildungscampus
  ganztagsschule gemeinschaftsschule gemeinschaftsgrundschule stadtteilschule forderschule sonderschule werkrealschule berufsschule berufskolleg fachschule fachoberschule handelsschule handelsakademie internat kolleg vorschule
  kinderkrippe krabbelstube krabbelgruppe kindertagesstatte tagesstatte kindertagesheim kinderhaus kinderladen spielgruppe kiga kigas kitas waldkindergarten ggs kgs igs gms hlw wmk wms borg hib asos
  scolaire athenee institut institution fondamentale secondaire gymnase garderie collegial cegep externat pensionnat polyvalente
  prep preparatory grammar comprehensive juniors convent gaelscoil gaelcholaiste colaiste bunscoil meanscoil naionra collegiate kindergarden playgroup prekindergarten
  creche campus klasse class grade montessori waldorf steiner international bilingual bilingue community catholic public private privat private prive privee university universitat universite uni hochschule fakultat faculte campus swimming music musikschule`);
/** What a child does with a school: "starts at", "geht in die", "entre à". */
export const ATTENDS = set('starts start starting goes go going attends attend attending enrolled joins joining geht gehen besucht besuchen kommt startet beginnt eingeschult va vont entre entrent inscrit inscrite scolarise pickup pick picking drop dropping dropped abholen bringen rentree pupil student eleve');
/** Said beside a school's name: "Kenyongasse parents", "class 1b in ...". */
export const SCHOOL_LIFE = set('class klasse classe year grade teacher lehrerin lehrer maitresse maitre kids parents eltern pta kiga children enfants kinder mums dads mamas papas pupils schuler eleves pickup abholung sortie');
export const SAINT = set('st saint sainte ste sankt');
/** Beside a saint's name, these say that no school is meant. */
export const CHURCH = set('church kirche pfarrkirche pfarre pfarrei kapelle eglise chapelle paroisse parish chapel cathedral hospital hopital krankenhaus spital clinic klinik');
/** People schools are named after everywhere: such a name needs the school beside it. */
export const FIGURES = set('victor hugo jules ferry jean jaures louis pasteur goethe schiller kennedy lincoln einstein marie pierre curie moliere mozart beethoven washington jefferson roosevelt sacre coeur sacred heart joseph marie mary josef johannes martin luther king anne frank saint exupery');
const SCHOOL_FILLER = set('de du des la le les l der die das den dem of the and und et in im am an zu a s');
export const schoolGeneric = (w: string): boolean => SCHOOL_WORDS.has(w) || SCHOOL_FILLER.has(w) || SAINT.has(w) || w.length < 2;

/**
 * Only about school: said in the same sentence as a word of the school's name, it is the school that is meant. German
 * words beginning with Schul-, Eltern- and Klassen- count as well.
 */
export const SCHOOL_TALK = set(`school schools schoolrun headteacher headmaster headmistress teacher teachers homework pta playground classroom classmates classmate schoolmates pupil pupils nursery kindergarten uniform assembly
  volksschule grundschule mittelschule primarschule gymnasium kindergarten kita krippe hort schule hausaufgaben hausubung unterricht lehrer lehrerin lehrerinnen mitschuler mitschulerin schuler schulerin schulerinnen pausenhof pausenplatz
  laternenfest laternenumzug raabeliechtliumzug rabeliechtliumzug sankt-martinsumzug zeugnis erstklassler erstklasslerin elternabend klasse
  ecole ecoles college lycee maternelle creche cantine cartable kermesse maitresse maitre eleve eleves instituteur institutrice professeur classe classes cp recre recreation directrice directeur direktorin direktor nachmittagsbetreuung eingeschrieben rentree devoirs garderie periscolaire`);

/** Before or after a name, not part of it. */
export const TITLES = set('dr mag prof dipl ing mba msc bsc phd ma ba md jr sr');

// ---- a first name that is also a word, opening a sentence ("Daisy has a nut allergy") ----

/** Everyday words given as first names. Listed alone, such a word is taken for a first name, not a surname. */
export const GIVEN_WORDS = set(`rose rosa daisy lily lilie poppy violet violette iris ivy heather hazel holly olive olivier rosemary marguerite capucine jacinthe hortense fern willow rowan ash jasper amber ruby pearl jade opal ginger basil sage
  hope faith grace joy melody harmony carol crystal destiny trinity dawn eve aurora aurore aube aria nova sky skye star stella luna sol paz luz mar river brook glen dale cliff clay forest summer autumn april may june august mai juin avril
  mark art bill rob sue drew chase chance grant jay guy dean earl duke prince max min miles pierce skip chip buddy buster sandy candy cherry peach coco robin wren martin merle colombe hunter mason carter cooper tanner harper piper
  parker taylor tyler page reed grey rusty wolf falk linde ernst frank kai heide jean pierre clement clemence prudence constance constant victoire victor gloire desire aime modeste severe loup ange noel pascal prune cerise fleur ambre
  paris austin dallas chelsea savannah sydney charlotte florence georgia victoria adelaide sofia madison lincoln jackson phoenix denver houston penny sienna will major lance`);
/** Of these, words for an idea, a material, money: they open a sentence without an article ("Hope is not lost"). */
export const IDEAS = set(`hope faith grace joy art bill grant chance chase harmony melody destiny crystal ginger basil sage rosemary olive cherry peach clay page major min sky dawn noel river forest cliff dale sol mar luz paz cerise`);
/** Small words that may stand between the name and its verb. */
export const BEFORE_VERB = set('ne n se s me m nous vous lui y also just really still always never only even already now');
export const VERBS_BE = set('is was isn wasn ist war est etait sera wird');
export const VERBS_HAVE = set('has had hasn hat hatte a avait aura');
/** Only people do this, whatever else the word means. */
export const PERSON_VERBS = set(`forgot forgets cried cries slept ate drank wore vergass vergisst weint weinte schlaft isst hustet oublie pleure pleurait dort tousse`);
/** "needs a lift", "needs you", but not "needs pruning". */
export const VERBS_NEED = set('needs needed braucht');
export const AFTER_NEED = set('a an her his some help you someone more new ein eine einen neue neuen hilfe noch');
/** Behind "can", "will", "kann": what people do, for a word that is also an idea. */
export const ACTIONS = set('come join attend eat bring wait swim play visit stay go make kommen mitkommen essen bringen mitgehen mitmachen warten venir manger participer rester aller jouer');
/** What people do, and now and then a thing. */
export const VERBS = set(`lost loses needn wears wore can could cannot couldn will won would wouldn should must may might does doesn did didn left leaves asked asks told tells said says thinks thought made makes found finds came comes went goes
  fell falls broke breaks cried cries felt feels eats drinks sleeps got gets took takes brought brings started starts turned turns lives lived plays played sings sang dances danced draws drew paints painted swims swam rides rode
  reads wants wanted loves loved likes liked hates hated enjoyed enjoys misses missed knows knew learnt learned hopes hoped wishes sends sent wrote writes attends joined joins saw sees met meets hurt hurts caught threw spoke speaks talks talked keeps kept
  kommt kam geht ging mochte mag muss musste kann konnte darf durfte will wollte soll sollte wurde fehlt fehlte verliert verlor freut fuhlt sagt sagte fragt fragte meint findet fand macht machte tragt trug ass trinkt schlief
  spielt spielte singt sang tanzt malt malte schwimmt fahrt fuhr liest las lernt lernte liebt liebte hasst wohnt wohnte schreibt schrieb bringt brachte nimmt nahm bleibt blieb startet beginnt feiert wunscht wartet
  va vient veut voulait peut pouvait doit devait aimerait voudrait pourra viendra ira fera devra commence fait fera fete souffre reste arrive arrivera adore aime deteste prefere porte dormait mange boit joue jouait chante danse
  dessine nage lit ecrit apprend sait sent dit demande pense croit trouve cherche perd prend prendra rentre revient part partira habite remercie attend attendait envoie`);
/** After "is": a state only a person is in. */
export const PERSON_IS = set(`allergic sick ill unwell poorly tired hungry thirsty shy scared afraid excited nervous upset sad happy sorry sleeping asleep awake coming going starting staying visiting turning learning playing bringing wearing looking feeling having doing getting
  running waiting ready late absent away home here back off vegetarian vegan coeliac celiac diabetic asthmatic autistic dyslexic five six seven eight nine ten eleven twelve
  krank allergisch mude hungrig schuchtern traurig aufgeregt erkaltet verkuhlt gesund wieder heute morgen gerade daheim zuhause bei noch unterwegs fertig dabei begeistert vegetarierin vegetarier vegan sechs sieben acht neun zehn elf zwolf
  malade allergique fatiguee fatigue contente content triste timide absente absent chez partie parti rentree rentre arrivee arrive tombee tombe nee inscrite inscrit enrhumee enrhume prete pret impatiente impatient ravie ravi desolee desole vegetarienne vegetarien
  asthmatique diabetique dyslexique`);
/** After French "a": what follows "has", not "à" ("Rose à vendre"). */
export const AFTER_A = set(`un une des oublie perdu laisse mange vomi dormi pleure adore aime fait dit eu ete pris mis vu lu bu recu appris demande commence fini termine casse trouve gagne joue chante dessine ecrit envoye peur faim soif froid chaud mal besoin envie hate sommeil
  tres trop bien beaucoup encore deja toujours aussi enfin attrape rate choisi grandi rencontre passe essaye voulu pu su du tousse decide prefere invite deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze`);
/** Anywhere behind the verb, these say that the sentence is about a person, a child above all. */
export const PERSON_SIGNS = set(`allergy allergies allergic fever temperature cough flu chickenpox nits asthma tummy headache toothache sick ill unwell poorly birthday homework doudou teddy lunchbox coat jacket shoes shoe gloves mittens scarf glasses backpack nappy nap bedtime
  dentist forgotten vergessen oublie
  fieber allergie allergien allergisch husten schnupfen grippe scharlach windpocken lause asthma bauchweh bauchschmerzen kopfweh kopfschmerzen krank geburtstag hausaufgaben jacke mutze schuhe schuh handschuhe schal brille rucksack jausenbox brotdose
  kuscheltier schnuller zahnarzt kinderarzt
  fievre toux grippe varicelle rhume gastro poux asthme malade allergique anniversaire devoirs manteau veste chaussures chaussure gants echarpe bonnet lunettes cartable biberon tetine dentiste pediatre`);
/** The same, but also said of a month, a town or a tree. */
export const PERSON_SIGNS_LOOSE = set(`doctor swimming ballet gymnastics piano violin guitar recorder lesson lessons class school nursery friend friends mum mom dad mummy daddy brother sister grandma grandpa
  arzt schwimmkurs turnen flotenunterricht klavier schule kindergarten kita freundin freund mama papa oma opa bruder schwester
  medecin piscine danse piano violon solfege ecole maternelle creche copine copain copains copines maman papa mamie papi frere soeur`);
/** After a name that is no month, place or German noun, one of these says as much. */
export const PRONOUNS = set('she he her his him hers sie ihr ihre ihren ihrem er sein seine seinen seinem elle son sa ses');
