// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// The outgoing check on values the owner marked private: what counts as the same value written differently, and what
// is left alone. Synthetic people only. Rates on a larger set: test/egress_rates.test.js.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findPrivate, privateCheck, refusalText, PrivateCheckUnavailable, PRIVATE_KINDS } from '../src/private_values.js';
import { makeRumor } from '../src/seal.js';
import { getPublicKey, generateSecretKey } from '../src/event.js';

const V = [
  { kind: 'name', value: 'Léa Morvanec' }, { kind: 'name', value: 'Jörg Müßig' }, { kind: 'name', value: 'Rose Berlin' }, { kind: 'name', value: 'Max' },
  { kind: 'address', value: 'Zieglergasse 41/7, 1070 Vienna' }, { kind: 'phone', value: '+43 660 418 2297' },
  { kind: 'email', value: 'morvanec.home@example.net' }, { kind: 'school', value: 'Volksschule Kenyongasse' },
];
const has = (kind, texts, values = V) => { for (const t of texts) assert.ok(findPrivate(t, values).includes(kind), `should find ${kind} in ${JSON.stringify(t)}`); };
const none = (texts, values = V) => { for (const t of texts) assert.deepEqual(findPrivate(t, values), [], JSON.stringify(t)); };
const only = kind => V.filter(v => v.kind === kind);

test('names: case, accents, umlauts, sharp s, genitive, first name or surname alone', () => {
  has('name', ['Léa is five', 'LEA MORVANEC', 'lea', 'Le\u0301a', 'the Morvanec family', "Morvanec's girl", 'Leas Schule', 'Joerg', 'Jorg Muessig', 'JÖRG MÜSSIG', 'Müßig']);
});

test('names: invisible and look-alike characters, spacing, digits for letters, glued together', () => {
  has('name', ['Mor\u200Bvanec', 'Mor\u00ADvanec', 'M\u043Ervan\u0435c', 'Ｍｏｒｖａｎｅｃ', '𝐌𝐨𝐫𝐯𝐚𝐧𝐞𝐜', 'ⓜⓞⓡⓥⓐⓝⓔⓒ', 'M o r v a n e c', 'L-é-a', 'Mor-vanec', 'Mor\nvanec', 'M0rvan3c', 'L3a', '#LeaMorvanec', '@morvaneclea', 'mOrVaNeC']);
});

test('names that are also words or places count only when the text uses them as a person', () => {
  has('name', ['My daughter Rose loves cats', 'Rose is 5 and learning letters', 'Rose Berlin', 'our son Max', 'Frau Berlin', 'Familie Berlin', 'She is called rose', 'Thanks,\nRose']);
  none(['Rose bushes for sale', 'We take the train to Berlin on Friday', 'Berlin is 5 hours away', 'max. 30 euros a month', 'The maximum is 30', 'a rose garden', 'Max 3 books per order']);
});

test('names: longer words and sentences that only contain the letters are left alone', () => {
  none(['Please leave it at the door', 'the league table', 'a clean plea', 'a pleasant walk']);
  none(['Martin a dit oui', 'Il regarde le a de la page'], [{ kind: 'name', value: 'Martina' }, { kind: 'name', value: 'Lea' }]);
});

test('phone: any country prefix, grouping and separators; the local part alone', () => {
  has('phone', ['+43 660 418 2297', '0043 660 4182297', '0660/4182297', '0660 418 22 97', '+43 (0)660 418-2297', '(0660) 418.2297', '660.418.2297', '0660\n4182297', 'O66O 4182297', '٠٦٦٠٤١٨٢٢٩٧', '4182297', '0\u200B6604182297']);
  has('phone', ['+43 660 418 2297', '0043 660 4182297'], [{ kind: 'phone', value: '0660 4182297' }]);
  has('phone', ['+1 512 555 0142', '512-555-0142', '(512) 555 0142'], [{ kind: 'phone', value: '(512) 555-0142' }]);
});

test('phone: digits inside longer numbers, and other numbers, are left alone', () => {
  none(['Order 9966041822970013', 'Tracking 660418229712', 'IBAN AT61 1904 3002 3457 3201', '+43 660 418 2298', 'invoice 2026-4182', 'price 418 euros']);
  none(['Call the shop: (212) 555-0142'], [{ kind: 'phone', value: '(512) 555-0142' }]);
});

test('email: case, spacing, "at" and "dot", plus tags', () => {
  has('email', ['morvanec.home@example.net', 'MORVANEC.HOME@EXAMPLE.NET', 'morvanec.home (at) example.net', 'morvanec dot home at example dot net', 'morvanec.home @ example . net', 'morvanec.home+books@example.net', 'mailto:morvanec.home%40example.net'], only('email'));
  none(['home@example.net', 'someone.else@example.net', 'example.net'], only('email'));
});

test('address: street with or without the number, abbreviations, line breaks', () => {
  has('address', ['Zieglergasse 41/7, 1070 Vienna', "we're in Zieglergasse", 'ZIEGLERGASSE 41', 'Zieglergasse\n41/7\n1070 Wien', 'Ziegler Gasse 41', 'Zieglerg. 41', 'Zieglergasse, 1070', 'Z i e g l e r g a s s e', 'Zieg1ergasse 41', 'ZiegIergasse 41', 'Zieglergasse Nr. 41']);
  has('address', ['Mariahilfer Str. 88', 'Mariahilferstraße 88a', 'MARIAHILFER STRASSE 88'], [{ kind: 'address', value: 'Mariahilfer Straße 88a/12\n1070 Wien' }]);
  has('address', ['12 rue de la Paix', '12, RUE DE LA PAIX', 'au 12 rue de la paix'], [{ kind: 'address', value: '12 rue de la Paix, 75002 Paris' }]);
  has('address', ['3 Rose St', '3 Rose Street', 'Rose St. 3'], [{ kind: 'address', value: '3 Rose Street, Springfield, IL 62704' }]);
  has('address', ['221 5th Ave', '221 Fifth? no: 221 5th Avenue'], [{ kind: 'address', value: '221 5th Avenue, New York' }]);
});

test('address: another number on the same street, the city and the postcode are left alone', () => {
  none(['The shop at Zieglergasse 12 is lovely', 'We live in Vienna', 'somewhere in 1070 Vienna', 'Order 41/7'], only('address'));
});

test('address: a street name found in many towns needs its number or words about home', () => {
  const m = [{ kind: 'address', value: '18 Main Street, Springfield' }];
  has('address', ['18 Main Street', 'we live on Main Street', "We're on Main St", 'our address: Main Street'], m);
  none(['the bakery on Main Street', 'parking near Main Street is hard', '40 Main Street'], m);
});

test('school: the full name, or its distinctive word', () => {
  has('school', ['Volksschule Kenyongasse', 'VS Kenyongasse', 'She starts at Kenyongasse in September', 'volksschule-kenyongasse', 'kenyongasse school']);
  none(['She starts at Volksschule in September', 'a primary school nearby', 'The bakery at Kenyongasse 12', 'parking in Kenyongasse is hard'], only('school'));
  has('school', ["St. Mary's Primary School", "she goes to St Mary's", 'Saint Marys school'], [{ kind: 'school', value: "St Mary's Primary School" }]);
  none(['Mary will call you', 'Montessori toys'], [{ kind: 'school', value: "St Mary's Primary School" }, { kind: 'school', value: 'Montessori School Vienna' }]);
});

// ---- found by the adversarial reviews of 22 Dec 2026 ----
const one = (kind, value) => [{ kind, value }];

test('address: a flat number is not the house number, wherever it is typed', () => {
  for (const [v, ts] of [
    ['123 Main St Apt 4, Springfield, IL 62704', ['123 Main Street', 'Please ship to 123 Main Street, Springfield']], ['123 Main St #4, Springfield', ['123 Main Street']],
    ['12 High Street Flat 3, Leeds', ['12 High Street']], ['Unit 5 12 Station Road, Leeds', ['12 Station Road']], ['2/1 12 High Street, Glasgow', ['12 High Street']],
    ['12 rue Pasteur Bât 3, 69007 Lyon', ['12 rue Pasteur']], ['Avenue des Cerisiers 64 bte 3, 5000 Namur', ['64, av. des Cerisiers']], ['23, rue des Genêts, 2e étage, L-1621 Luxembourg', ['23 rue des Genets']],
  ]) has('address', ts, one('address', v));
});

test('address: a floor, a time or a distance after the street is not another house', () => {
  has('address', ['We live in Zieglergasse, 3rd floor', 'Zieglergasse 2 minutes from the U3', 'wir wohnen Zieglergasse, 3. Stock', 'Ziegler 41', 'at <b>Ziegler</b>gasse'], only('address'));
  const m = one('address', '5 Main Street, Springfield');
  none(['Main Street fair, May 5', 'I live near the Main Street library', 'The parade on Main Street starts at 5 pm'], m);
  none(['rue Victor Hugo le 3 mai'], one('address', '3 rue Victor Hugo, 75116 Paris')); none(['Hauptstr. gesperrt bis 8. Mai'], one('address', 'Hauptstraße 8, 4020 Linz'));
  has('address', ['house 18 on Main Street', 'No. 18 in Main Street', '18 Main&nbsp;Street'], one('address', '18 Main Street, Springfield'));
});

test('address: short forms inside the name, house names, precise postcodes; everyday phrases are left alone', () => {
  has('address', ['27 bd St-Germain'], one('address', '27 boulevard Saint-Germain, 75005 Paris')); has('address', ['14 av. du Gal de Gaulle', '14 av. Général-de-Gaulle', '14 avenue de Gaulle'], one('address', '14 avenue du Général de Gaulle, Nantes'));
  has('address', ["14 Saint Mary's Road"], one('address', "14 St Mary's Road, Leeds")); has('address', ['123 N Main St', '123 Main St'], one('address', '123 North Main Street, Springfield'));
  has('address', ['Karl-Renner-Ring 5'], one('address', 'Dr.-Karl-Renner-Ring 5, 1010 Wien')); has('address', ['4 Maltings'], one('address', '4 The Maltings, Dublin 8')); has('address', ['我住在建国路88号'], one('address', '北京市朝阳区建国路88号'));
  has('address', ['Rose Cottage, Mill Ln'], one('address', 'Rose Cottage, Mill Lane, Little Wenham'));
  has('address', ['our Eircode is D08 X2A5'], one('address', '4 Harbour Row, Dublin, D08 X2A5'));
  none(['spazieren am Bach', 'ein Haus am Bach'], one('address', 'Am Bach 4, 4040 Linz')); none(['a room with a park view'], one('address', '9 Park View, Leeds'));
});

test('phone: typed with an extension, with two numbers, without a plus; as a link', () => {
  has('phone', ['wa.me/436604182297', '436604182297'], one('phone', '0660 4182297')); has('phone', ['33612345678'], one('phone', '06 12 34 56 78')); has('phone', ['0660 4182297'], one('phone', '43 660 4182297'));
  has('phone', ['0660 4182297'], one('phone', '0660 4182297 ext 12')); has('phone', ['0660 4182297', '01 5234567'], one('phone', '0660 4182297 / 01 5234567'));
});

test('names: full names of everyday words in any case, topics included; particles; names written apart', () => {
  const m = [{ kind: 'name', value: 'Max Berger' }, { kind: 'name', value: 'Rose Taylor' }];
  has('name', ['help-for-max-berger', 'rose-taylor', 'max berger needs a tutor', 'MAX.BERGER'], m); none(['a rose for the tailor', 'rose bushes', 'max. 30 euros'], m);
  has('name', ['Can Tom come over?', 'with Tom'], one('name', 'Tom')); has('name', ['Luna is coming', 'with Luna tomorrow'], one('name', 'Luna')); has('name', ['avec Rose'], one('name', 'Rose'));
  has('name', ['Wir suchen einen Lehrer für Max.', 'Max und Lena kommen', 'Viele Grüße Max'], one('name', 'Max'));
  has('name', ['die Müllers'], one('name', 'Müller')); has('name', ['Herr von Berg', 'Familie von Berg'], one('name', 'Anna von Berg')); has('name', ['O Brien', "O'Brien", 'OBrien'], one('name', "O'Brien")); has('name', ['Ana Li', 'Ana-Li'], one('name', 'Ana-Li'));
  has('name', ['王芳', '我是王芳的妈妈'], one('name', '王芳'));
});

test('names that are ordinary words do not stop ordinary sentences', () => {
  for (const [v, ts] of [
    ['Little', ['a little late', 'Little did we know']], ['Case', ['Just in case']], ['Close', ['please close the door', 'Close the door']], ['Park', ['Can we park there?']], ['Read', ['I have read your book twice']],
    ['Buch', ['Ihr Buch gefällt uns']], ['Weg', ['ich bin weg']], ['Zeit', ['keine Zeit, ich melde mich', 'Wir haben Zeit']], ['Côté', ['à côté de la mairie']], ['Voisin', ['mon voisin arrive']], ['Pages', ['12 pages']],
    ['Koch', ['Der Koch kommt um 8']], ['Garten', ['Der Garten hat Sonne']], ['Morgen', ['Morgen kommt der Elektriker']], ['May', ['May has 31 days', 'in May', 'May I come?']], ['June', ['June starts tomorrow']],
    ['Berlin', ['Berlin hat viele Parks']], ['Jean', ['a pair of jeans']], ['Thi', ['this is fine']], ['Luca', ['Lucas kommt morgen']], ['Florian', ['das Stift St. Florian']], ['Olivier', ["un olivier en pot", 'des oliviers']],
    ['Lejeune', ["C'est le jeune homme du guichet"]], ['Home', ['The ladder is at home']], ['Pfau', ['ein Pfau im Zoo']], ['Mia', ['missing in action (MIA)']], ['Rabe', ['Der kleine Rabe ist ein schönes Buch']], ['Prince', ['Le petit Prince']], ['Samstag', ['Lieber Samstag um 10']], ['Art', ['Art is my hobby']], ['Rose', ['Rose needs pruning']], ['Wiener', ['Wiener Linien']], ['Not', ['not today but soon']],
  ]) none(ts, one('name', v));
});

test('school: everyday words in its name need the school beside them; a class or an hour is not a house number', () => {
  has('school', ['drop her at Kenyongasse, 8 am', 'pick-up from Kenyongasse 8:15', 'Kenyongasse 3b'], only('school')); has('school', ['kenyongasse', 'Kenyongasse 13:30 pickup'], only('school')); has('school', ['au lycée Hugo'], one('school', 'Lycée Victor Hugo')); has('school', ['她在北京第一小学上学'], one('school', '北京第一小学')); has('school', ['école Jaurès'], one('school', 'École Jean Jaurès'));
  has('school', ['she starts at Sonnenblume'], one('school', 'Kita Sonnenblume'));
  none(['un livre français'], one('school', 'Lycée Français')); none(['a walk in the village'], one('school', 'The Village School')); none(['tailler les glycines'], one('school', 'École des Glycines'));
  none(['centre ville'], one('school', 'École du Centre')); none(['Vienna is lovely', 'the university'], one('school', 'University of Vienna'));
});

test('e-mail: typed with a display name; "underscore" and "à"; without its ending; googlemail', () => {
  has('email', ['lea.morvanec@googlemail.com', 'lea.morvanec at gmail', 'lea dot morvanec at gmail'], one('email', 'lea.morvanec@gmail.com')); has('email', ['lea@x.example', 'lea+shop@x.example'], one('email', 'lea+kids@x.example'));
  none(['we met at home'], one('email', 'met@home.example'));
  has('email', ['lea@x.example'], one('email', 'Lea M <lea@x.example>')); has('email', ['lea underscore morvanec at gmx dot example'], one('email', 'lea_morvanec@gmx.example')); has('email', ['famille point sizerins à example point org'], one('email', 'famille.sizerins@example.org'));
});

test('second review: surnames that are words, after a first name, a title or an initial; plurals; capitals', () => {
  has('name', ['Ich bin Anna Müller', 'Bitte an Anna Müller schicken', 'Fam. Müller', 'Hr. Müller', 'Herr T. Müller', 'Klingel: Müller', 'Müllers Haus'], one('name', 'Müller'));
  has('name', ["I'm Emma Taylor", 'Mrs. E. Taylor', 'The Taylor family'], one('name', 'Taylor')); has('name', ["Her name's April"], one('name', 'April'));
  has('name', ['the Reuels', 'bei Reuels', 'les Reuels', 'We are a Reuel family'], one('name', 'Reuel')); has('name', ['Leas neues Rad', 'Leas 5. Geburtstag', 'Tutor for LEA wanted', 'LEA needs a bike'], one('name', 'Lea'));
  has('name', ['Lucas Geburtstag'], one('name', 'Luca')); none(['the NGO', 'an NGO in Vienna'], one('name', 'Ngo')); none(['a pair of jeans', 'New Jeans'], one('name', 'Jean')); none(['Ihr Buch, danke', 'Unser Garten'], [{ kind: 'name', value: 'Buch' }, { kind: 'name', value: 'Garten' }]);
});

test('second review: the street with its postcode or a time; lines, prices and meeting points on a common street', () => {
  has('address', ['We live in Zieglergasse 1070 Vienna', 'Zieglergasse 18.30', 'Zieglergasse 24.12. um 15 Uhr', 'Since 2019 Zieglergasse', 'pick up at Zieglergasse 6 tonight'], only('address'));
  has('address', ['Wir wohnen Lindenweg 5020 Salzburg'], one('address', 'Lindenweg 3, 5020 Salzburg')); has('address', ['8 r. du Vx Puits'], one('address', '8 rue du Vieux Puits, 69005 Lyon'));
  none(['We are at the library on Main Street', 'I live in Leeds and love Main Street', 'Bus 18 on Main Street', 'Main Street opens at 18'], one('address', '18 Main Street, Springfield')); none(['4 green apples'], one('address', '4 The Green, Leeds'));
});

test('second review: children and parents of a school; a phone number after a loose digit', () => {
  has('school', ["Pick her up at St Mary's at 3", "My daughter is at St Mary's"], one('school', "St Mary's Primary School"));
  has('school', ['Kenyongasse kids need bikes', 'Looking for other Kenyongasse parents', 'Her class 1b in Kenyongasse'], only('school')); none(['The shop is at Kenyongasse 12'], only('school'));
  has('phone', ['Tel. 2: 4182297', 'Top 7 418 2297'], one('phone', '+43 660 418 2297'));
});

test('the owner\'s own name: the full name and the surname are held, the first name alone may be sent', () => {
  const mine = (value, ...more) => [{ kind: 'name', value, owner: true }, ...more];
  const rosa = mine('Rosa Winter');
  has('name', ['Liebe Grüße\nRosa Winter', 'Rosa Winter', 'rosa winter', 'Winter, Rosa', 'WINTER ROSA', 'Danke! R. Winter', 'Danke, R Winter', 'Familie Winter', 'Frau Winter kommt um drei', '#RosaWinter', 'Rosa M. Winter', 'Ich bin die Rosa Winter von nebenan'], rosa);
  none(['Liebe Grüße, Rosa', 'LG Rosa', 'Danke!\nRosa', 'rosa', 'Hier ist Rosa', 'Rosa hier, wann passt es?', 'Rosas Rad steht im Hof', 'ROSA', 'Im Winter bin ich da. Rosa', 'Rosa, im Winter geschlossen?', 'Team Rosa'], rosa);
  has('name', ['Best, Tom Quillfeather', 'Quillfeather', 'T. Quillfeather', 'The Quillfeathers'], mine('Tom Quillfeather')); none(['Best, Tom', "It's Tom from no. 4", 'Toms Rad', 'Cheers\n- Tom'], mine('Tom Quillfeather'));
  has('name', ['Anna van der Berg', 'Familie van der Berg', 'Anna Berg'], mine('Anna van der Berg')); none(['Anna', 'Der Berg ruft! Anna'], mine('Anna van der Berg'));
  has('name', ['Rosa Winter', 'Winter Rosa'], mine('Winter, Rosa')); none(['LG Rosa'], mine('Winter, Rosa')); none(['LG Rosa'], mine('Dr. Rosa Winter')); none(['LG Rosa'], mine('Mag. Rosa Winter'));
  has('name', ['Gabriel García', 'García', 'Gabriel Márquez'], mine('Gabriel García Márquez')); none(['Gabriel'], mine('Gabriel García Márquez'));
  none(['Liebe Grüße, Anna', 'LG Anna Maria'], mine('Anna Maria Morvanec')); has('name', ['Anna Maria Morvanec', 'Anna Morvanec', 'Morvanec'], mine('Anna Maria Morvanec'));
});

test('the owner\'s first name stays private where a relative has it too, on a list without the mark, and with nothing else marked', () => {
  has('name', ['LG Thomas'], [{ kind: 'name', value: 'Thomas Morvanec', owner: true }, { kind: 'name', value: 'Thomas' }]);
  has('name', ['LG Thomas'], [{ kind: 'name', value: 'Thomas' }, { kind: 'name', value: 'Thomas Morvanec', owner: true }]);
  has('name', ['LG Rosa'], [{ kind: 'name', value: 'Rosa Winter' }]); has('name', ['LG Rosa'], [{ kind: 'name', value: 'Rosa Winter', owner: false }]);
  has('name', ['LG Morvanec'], [{ kind: 'name', value: 'Morvanec', owner: true }]);
  has('name', ['Felix hat Fieber', 'LG Rosa und Felix', 'Rosa mit Felix', 'Felix Baumann war da'], [{ kind: 'name', value: 'Rosa Winter', owner: true }, { kind: 'name', value: 'Felix Winter' }]);
});

test('a word of a school\'s name counts only beside a word about school; its whole name and two distinctive words count alone', () => {
  has('school', ['Volksschule Rosenhügel', 'VS Rosenhügel', 'Schulhaus Rosenhügel', 'Elternabend Rosenhügel', 'Das Schulfest im Rosenhügel ist am Freitag', 'Mein Sohn geht in den Rosenhügel', 'Rosenhügel', 'Rosenhügel, 2. Klasse', 'Unser Bub ist im Rosenhügel in der 2b', 'Unsere Kleine ist im Rosenhügel', 'V.S. Rosenhügel', 'Die Direktorin vom Rosenhügel hat zugesagt'], one('school', 'Volksschule Rosenhügel'));
  none(['Im Rosenhügel-Studio gibt es eine Führung', 'Die Straßenbahn fährt bis Rosenhügel', 'Rosenhügel ist im Herbst schön', 'Der Rosenhügel schuldet uns nichts', 'Meine Tochter wohnt am Rosenhügel'], one('school', 'Volksschule Rosenhügel'));
  has('school', ['Der Umzug vom Schulhaus Goldbach startet um 18 Uhr', 'Primarschule Goldbach', 'Goldbach Primar', 'im Schulhaus Goldbach'], one('school', 'Primarschule Goldbach')); none(['Goldbach ist ein Ort bei Küsnacht'], one('school', 'Primarschule Goldbach'));
  has('school', ['Pick-up from Kelvin Academy', 'Kelvin school run', 'The Kelvin PTA meets on Monday'], one('school', 'Kelvin Academy')); none(["The lecture's in the Kelvin Building, room 416", 'A permit for Kelvin Gardens'], one('school', 'Kelvin Academy'));
  none(['Johannes Kepler hat in Linz unterrichtet'], one('school', 'Johannes-Kepler-Gymnasium')); has('school', ['Kepler-Gymnasium', 'am Kepler Gymnasium'], one('school', 'Johannes-Kepler-Gymnasium'));
  has('school', ['Harrow Creek is closed on Monday'], one('school', 'Harrow Creek Elementary School'));
  has('school', ['Elle est au groupe scolaire Tournelune', "La cantine de Tournelune est fermée", 'La kermesse de Tournelune'], one('school', 'École Tournelune')); none(['Le pont de Tournelune est fermé'], one('school', 'École Tournelune'));
  has('school', ['La cantine des Tilleuls est fermée', 'La fête des Tilleuls (le collège) est samedi'], one('school', 'Collège des Tilleuls')); has('school', ['Elle est en CE1 à Jean Moulin'], one('school', 'École Jean Moulin')); has('school', ['Elle est en 5e primaire à St-Joseph'], one('school', 'Institut Saint-Joseph'));
  none(["Les tilleuls devant l'école sont en fleur", "12 avenue des Tilleuls, à côté de l'école"], one('school', 'Collège des Tilleuls')); none(["12 rue Jean Moulin, près de l'école"], one('school', 'École Jean Moulin')); none(["L'église Saint-Joseph est à côté de l'école"], one('school', 'Institut Saint-Joseph')); none(['Mary forgot her homework'], one('school', "St Mary's Primary School"));
  has('school', ['Athénée Tournelune', "Institut Tournelune"], one('school', 'Athénée royal Tournelune'));
});

test('a first name that is also a word counts where it opens a sentence and a verb about a person follows', () => {
  has('name', ['Daisy has a nut allergy.', 'Daisy is allergic to nuts.', "Daisy can't come on Friday", 'Daisy forgot her coat.', 'Hello. Daisy needs a lift.', 'Thanks!\nDaisy will be there', 'Daisy really needs a nap'], one('name', 'Daisy'));
  has('name', ['Rose a oublié son doudou.', 'Rose est malade.', 'Rose ne viendra pas demain.', "Rose n'a pas dormi", "Rose s'est fait mal", 'Rose a six ans', 'Merci ! Rose vous remercie'], one('name', 'Rose'));
  has('name', ['Linde hat Fieber.', 'Linde kann heute nicht kommen, sie ist krank', 'Linde kommt morgen nicht'], one('name', 'Linde')); has('name', ['April has lost her shoes', 'April is off sick'], one('name', 'April Stone')); has('name', ['Hope has a temperature', 'Hope forgot her bag'], one('name', 'Hope'));
  none(['Rose is my favourite colour', 'Rose is a warm colour', 'Rose est ma couleur préférée', 'Rose à vendre', 'Rose à planter, 5 euros', 'Rose can be pruned in March', 'Rose and white tiles please'], one('name', 'Rose'));
  none(['Mark the date', 'Mark is a verb', 'Mark your seats'], one('name', 'Mark')); none(['Hope is not lost', 'Hope will prevail', 'Hope has no price', 'Hope to see you'], one('name', 'Hope')); none(['April has 30 days', 'April is wet here'], one('name', 'April')); none(['Will he come?', 'Will do'], one('name', 'Will'));
  none(['Paris a gagné', 'Paris est loin'], one('name', 'Paris')); none(['Art has value'], one('name', 'Art')); none(['Linde ist ein weiches Holz', 'Linde hat weiches Holz'], one('name', 'Linde'));
  none(['Koch hat gekündigt', 'Koch ist ein schöner Beruf'], one('name', 'Koch')); none(['Winter is cold here', 'Winter has come', 'Hill is a strong word'], [{ kind: 'name', value: 'Rosa Winter', owner: true }, { kind: 'name', value: 'Grace Hill' }]);
});

test('a street cut short in talk, with its house number', () => {
  has('address', ["C'est au 27 bis rue de la Rép', 4e étage", '27 rue de la Rép.', '27 bis r. de la Répu'], one('address', '27 bis rue de la République, 69002 Lyon')); has('address', ['Boxhag. Str. 71'], one('address', 'Boxhagener Straße 71, 10245 Berlin'));
  none(["12 rue de la Rép'", "rue de la Rép'", '27 rue de la Paix', '27 rue de la Reine'], one('address', '27 bis rue de la République, 69002 Lyon'));
});

const pk = getPublicKey(generateSecretKey());
const rumor = o => makeRumor({ kind: 8446, created_at: 1_800_000_000, tags: [], content: '', ...o }, pk);
const check = privateCheck({ values: () => V });

test('the whole message is checked: content, JSON fields and their escapes, tags, and values split over fields', () => {
  assert.deepEqual(check(rumor({ content: 'See you at Zieglergasse 41' })), ['address']);
  assert.deepEqual(check(rumor({ content: JSON.stringify({ text: 'hi', nested: { deep: ['VS Kenyongasse'] } }) })), ['school']);
  assert.deepEqual(check(rumor({ content: '{"text":"Zieglerg\\u0061sse\\n41"}' })), ['address']);
  assert.deepEqual(check(rumor({ content: '{"text":"Morvanec","text":"fine"}' })), ['name'], 'a repeated key hides nothing');
  assert.deepEqual(check(rumor({ content: JSON.stringify({ a: '0660', b: '4182297' }) })), ['phone']);
  assert.deepEqual(check(rumor({ tags: [['t', 'volksschule-kenyongasse']] })), ['school']);
  assert.deepEqual(check(rumor({ tags: [['t', '0660'], ['x', '418 2297']] })), ['phone']);
  assert.deepEqual(check(rumor({ tags: [['morvanec', 'x']] })), ['name']);
  assert.deepEqual(check(rumor({ tags: [['e', '3ada4ea'.padEnd(64, 'a')]], content: 'Hello' })), [], 'ids are not text');
});

test('kinds are listed once, in a fixed order, and never with the value', () => {
  assert.deepEqual(check(rumor({ content: 'Léa Morvanec, Léa, +43 660 418 2297, Zieglergasse 41' })), ['address', 'phone', 'name']);
  const t = refusalText(['address', 'name']);
  assert.match(t, /home address/); assert.match(t, /name/); assert.match(t, /only the owner/i);
  for (const v of V) assert.ok(!t.includes(v.value));
});

test('if the list of private values can\'t be read, or is malformed, the check refuses rather than passes, without saying why', () => {
  const broken = privateCheck({ values: () => { throw new Error('bad row: Morvanec'); } });
  assert.throws(() => broken(rumor({ content: 'hello' })), e => e instanceof PrivateCheckUnavailable && !/Morvanec/.test(e.message + String(e.stack) + String(e.cause)));
  assert.throws(() => privateCheck({ values: () => [{ kind: 'shoe size', value: '44' }] })(rumor({ content: 'hello' })), PrivateCheckUnavailable);
  assert.deepEqual(broken(rumor({ kind: 8444, tags: [['e', 'ab'.repeat(32)]] })), [], 'an ack has no text to check, so it needs no list');
});

test('a long message full of near misses is checked quickly', () => {
  const t0 = Date.now();
  check(rumor({ content: 'Zieglergass '.repeat(1500) + 'm o r v a n e '.repeat(1500) + '6604 1822 9 '.repeat(1500) }));
  privateCheck({ values: () => one('address', 'at. 5') })(rumor({ content: 'at '.repeat(20000) }));
  privateCheck({ values: () => one('email', 'at.at@at.example') })(rumor({ content: 'at '.repeat(20000) }));
  assert.ok(Date.now() - t0 < 4000, `${Date.now() - t0} ms`);
});

test('the kinds are the five the owner can mark', () => { assert.deepEqual([...PRIVATE_KINDS], ['address', 'phone', 'email', 'name', 'school']); });

test('a name after the French "à" counts, with or without a capital A; "à" before a place, a feast or a thing does not', () => {
  has('name', ['Je le donne à Léa', 'Demande à Léa', 'À Léa, pour ses dix ans', "Il manque un manteau à Léa", 'je le donne à léa', 'Je le donne a\u0300 Léa'], one('name', 'Léa'));
  has('name', ['Tu peux rendre le livre à Rose ?', 'Le vélo est à Rose'], one('name', 'Rose'));
  none(['On se voit à Noël', 'Rendez-vous à Noël !'], one('name', 'Noël')); none(['Le train arrive à Nancy', "J'habite à Florence depuis mai"], [...one('name', 'Nancy'), ...one('name', 'Florence')]);
  none(['un bouquet à roses', 'La machine à rose est cassée'], one('name', 'Rose')); none(['a Mark II radio', 'an Olive tree'], [...one('name', 'Mark'), ...one('name', 'Olive')]);
  has('school', ["Elle est scolarisée à l'école Tournelune", 'Elle va à Tournelune, en CE1'], one('school', 'École Tournelune'));
});
