"""A made-up vault of 200 linked notes and 60 questions about it, for scripts/vault_exam.py.

Everything here is invented: Robin, who runs a small pottery studio, a garden plot and a boat with friends. `write(folder)` makes the
same files every time. The facts the questions ask for stand in FACTS, by hand; the rest of each note is filler from the word banks
below, so that notes are as long as real ones (half of them over 4,000 characters) and share everyday words with the questions.

QUESTIONS were written before any new search was, and are not to be fitted to one. Each has the words the person says, and `gold`:
the passages (note, heading) that hold the answer, all of them needed. No gold: it is not in the vault.
Kinds: named (the note's own words), other (none of the passage's own words), linked (two notes, one linked from the other), date,
person, absent.
"""
import os
import random
from datetime import date, timedelta
from pathlib import Path

# path -> (front matter, [(heading, text)]). "" is the text above the first heading.
FACTS = {
    "Vault Index.md": ({}, [
        ("", "Where things are. Start here."),
        ("Areas", "[[Studio]] is the pottery business. [[Garden plot]] is the allotment. [[Marigold]] is the boat. [[House]] is everything at home. [[Health]] and [[Money]] are what they say."),
        ("Projects", "[[Kiln replacement]], [[Autumn market]], [[Glaze library]], [[Harbour course]], [[Website relaunch]], [[Bathroom repair]], [[Plot irrigation]]."),
        ("People", "One note for each person in the People folder."),
        ("Rules", "Daily notes are named by their date. Decisions go into the project's note, not into the daily note.")]),
    "Areas/Studio.md": ({"tags": ["business"], "aliases": ["The pottery"]}, [
        ("Opening hours", "Open to visitors from Thursday to Saturday, ten to four. Closed in the whole of February for the yearly clean."),
        ("Rent", "The lease runs to the end of September 2028. The rent is 840 a month and goes up by 2 percent each January. The landlord is [[Ottilie Brandt]]."),
        ("Clay", "The everyday body is a buff stoneware, ordered from [[Fenwick Clay Works]] in bags of 12.5 kilos. Reorder when eight bags are left."),
        ("Insurance", "The policy number is in the grey folder. It covers visitors and stock, and it does not cover a kiln older than fifteen years. See [[Kiln replacement]].")]),
    "Areas/Garden plot.md": ({"tags": ["garden"]}, [
        ("Rules of the site", "No bonfires from April to October. Sheds up to six square metres. The gate is locked at dusk."),
        ("Beds", "Six beds. Bed four is resting this year under clover. Bed six is for [[Dahlias]]."),
        ("Water", "One tap for each four plots, off from November to March. The plan for our own is in [[Plot irrigation]].")]),
    "Areas/Marigold.md": ({"tags": ["boat"], "aliases": ["The boat"]}, [
        ("The boat", "A wooden day sailer of 5.8 metres, built in 1974, shared between [[Casimir Holt]], [[Junia Veld]] and me."),
        ("Mooring", "Berth 27 on the north pontoon. The harbour fee is paid by the eldest of us and split three ways."),
        ("Engine", "An outboard of 4 horsepower. It needs a fuel mix of fifty to one. Never run it dry."),
        ("Lifting out", "Out of the water in the last week of October, back in after Easter. The yard is [[Pellworm Yard]].")]),
    "Areas/House.md": ({"tags": ["home"]}, [
        ("Boiler", "Serviced each September by [[Tavish Moor]]. The pressure should stand at 1.4 bar when cold."),
        ("Paint", "The hall is a grey green called Lichen 4. Half a tin is left on the top shelf of the shed."),
        ("Neighbours", "[[Perpetua Lind]] on the left has our spare key.")]),
    "Areas/Health.md": ({"tags": ["private"]}, [
        ("Back", "The physiotherapist said: ten minutes of the floor routine each morning, and no wedging of clay for longer than twenty minutes at a stretch."),
        ("Allergies", "Penicillin gives me a rash. Nothing else is known."),
        ("Glasses", "Last eye test in May. Left minus 1.75, right minus 2.25.")]),
    "Areas/Money.md": ({"tags": ["private"]}, [
        ("Accounts", "One account for the studio, one for the house. The boat has its own small kitty, kept by [[Junia Veld]]."),
        ("Tax", "The return is made by [[Alaric Penn]]. He wants the papers by the middle of January."),
        ("Saving", "Three months of costs stay untouched. Beyond that, half goes to the kiln.")]),
    "Projects/Kiln replacement.md": ({"tags": ["studio", "project"], "status": "running"}, [
        ("Why", "The old front loader dates from 2009 and its door seal leaks. Firings take two hours longer than they did."),
        ("Decision", "We take the Ravensworth 220, a top loader with three heating zones, and not the larger Ombra. The Ombra would need a new supply cable."),
        ("Cost", "The quote is 6,450 with delivery and the old one taken away. A third is paid on ordering. Paid from the account described in [[Money]]."),
        ("Electrician", "[[Tavish Moor]] does the connection. He needs the wall behind it clear by 90 centimetres.")]),
    "Projects/Autumn market.md": ({"tags": ["studio", "project"]}, [
        ("Stall", "Our stall is number 14, by the fountain, together with the weaver [[Isolde Carrow]]."),
        ("What to bring", "Sixty mugs, thirty bowls, ten lidded jars and no plates: plates did not sell last year."),
        ("Money box", "A float of 150 in small coins. The card reader needs the phone's hotspot, there is no other signal on the square.")]),
    "Projects/Glaze library.md": ({"tags": ["studio", "project"], "aliases": ["Test tiles"]}, [
        ("System", "Each tile has a letter for the clay and a number for the recipe. The board hangs next to the sink."),
        ("Best so far", "Recipe 31 on the buff body: a soft blue that breaks to rust at the rim. It is on [[Tidewater blue]]."),
        ("Failures", "Everything with more than 12 percent lithium crawled.")]),
    "Projects/Harbour course.md": ({"tags": ["boat", "project"]}, [
        ("Course", "Eight evenings for the coastal skipper's certificate, taught by [[Wendeline Oss]] at the harbour school."),
        ("Exam", "The written part is multiple choice, forty questions, and thirty must be right. The practical part is a night entry."),
        ("Weak spots", "Tidal streams and the lights of fishing boats. Practise those.")]),
    "Projects/Website relaunch.md": ({"tags": ["studio", "project"]}, [
        ("Aim", "Fewer pages: what we make, courses, where we are. No shop."),
        ("Photos", "Taken by [[Benedikt Rao]] in daylight at the north window. He is paid in bowls."),
        ("Address", "The name is registered until 2029 with the same company as the mail.")]),
    "Projects/Bathroom repair.md": ({"tags": ["home", "project"]}, [
        ("Damage", "Water came through behind the bath, because the sealing strip had shrunk."),
        ("Tiles", "The old ones are not made any more. [[Fenwick Clay Works]] can press sixty in the same size."),
        ("Order of work", "Dry for three weeks, then the board, then sealing twice, then tiles.")]),
    "Projects/Plot irrigation.md": ({"tags": ["garden", "project"]}, [
        ("Plan", "Two linked barrels under the shed roof and a drip hose to beds one to three. No pump."),
        ("Parts", "Barrels of 200 litres from [[Perpetua Lind]], who has two to give away."),
        ("Leak", "The joint at bed two drips. It wants tape and a longer clip.")]),
    "Reference/Tidewater blue.md": ({"tags": ["glaze"], "aliases": ["Recipe 31"]}, [
        ("Recipe", "Nepheline 42, whiting 18, quartz 24, china clay 10, red iron oxide 4, cobalt carbonate 2."),
        ("Firing", "Cone 6 in oxidation, with a slow cool from 1,100 to 900 degrees over two hours. Without the slow cool it stays flat grey."),
        ("Safety", "Mixed only with the mask on. Not for the inside of drinking cups until the leaching test is back.")]),
    "Reference/Dahlias.md": ({"tags": ["garden"]}, [
        ("Lifting", "Lift the tubers after the first frost has blackened the leaves, dry them upside down for a week, store in barely damp sand."),
        ("Sorts", "Best cut flower: Bishop's Ember. Too tall for the bed: Morning Baron.")]),
    "Reference/Fenwick Clay Works.md": ({"tags": ["supplier"]}, [
        ("Ordering", "Order by noon on Tuesday for delivery on Friday. The driver does not carry upstairs."),
        ("Contact", "Ask for [[Leopold Marsh]] at the trade counter. Our customer number is F-2208.")]),
    "Reference/Pellworm Yard.md": ({"tags": ["boat", "supplier"]}, [
        ("Prices", "Lifting out costs 95 each way. Winter storage outdoors is 31 a metre."),
        ("Hull", "In 2025 they found soft wood at the stern post and scarfed in a new piece of oak."),
        ("Booking", "Book the crane by the first of September, or there is no place before December.")]),
    "Reference/Sourdough.md": ({"tags": ["kitchen"], "aliases": ["Bread"]}, [
        ("Starter", "Fed with equal weights of rye and water. In the fridge it keeps for ten days without food."),
        ("Loaf", "500 flour, 350 water, 100 starter, 10 salt. Baked in the covered pot at 240 for 25 minutes, then 20 without the lid.")]),
    "Reference/First aid for the kiln.md": ({"tags": ["studio"]}, [
        ("Error E4", "The thermocouple has come loose. Switch off at the wall, push it back in by two centimetres, start again."),
        ("Power cut", "Leave the lid shut. Below 600 degrees the load is safe; above that, note the time and refire from the start.")]),
    "Reference/Course for beginners.md": ({"tags": ["studio", "teaching"]}, [
        ("Shape of the day", "Six people at most. Pinch pots before lunch, a slab dish after. They collect the pieces three weeks later."),
        ("Price", "75 for the day with clay and firing. Half back when someone cancels a week before."),
        ("Apron", "Tell them to come with short nails and old shoes.")]),
    "Reference/Winter tyres.md": ({"tags": ["car"]}, [
        ("Van", "Size 205/65 R16. The set is stored at the garage of [[Dorothea Quill]], and it is good for two more seasons.")]),
    "Reference/Camera settings.md": ({"tags": ["photo"]}, [
        ("Pots on white", "Aperture 8, tripod, the lamp from the left through paper. Turn the pot until the rim shines in one place only.")]),
    "People/Ottilie Brandt.md": ({"tags": ["person"]}, [
        ("Who", "Owns the building of the studio. Lives abroad from December to March and then answers only letters."),
        ("Likes", "She collects green glazed birds. A small one each Christmas has kept the rent friendly.")]),
    "People/Casimir Holt.md": ({"tags": ["person", "boat"]}, [
        ("Who", "Friend since school, shares the boat. Marine carpenter by trade, works at night in the lighthouse museum."),
        ("Family", "Married to Rosalind. Their twins Ned and Hattie were born on 9 June."),
        ("Food", "Eats no nuts at all: they close his throat. Ask before any cake.")]),
    "People/Junia Veld.md": ({"tags": ["person", "boat"]}, [
        ("Who", "Third owner of the boat. Teaches chemistry, and checks my glaze sums."),
        ("Birthday", "17 November. She wants no presents, only a walk.")]),
    "People/Tavish Moor.md": ({"tags": ["person", "trade"]}, [
        ("Who", "Electrician and heating engineer. Honest and slow. Works alone."),
        ("Reaching him", "Only by text message, before eight in the morning. He never picks up."),
        ("Owes", "He still has our long ladder.")]),
    "People/Perpetua Lind.md": ({"tags": ["person"]}, [
        ("Who", "Neighbour on the left. Retired from the railway."),
        ("Cat", "Her cat Admiral gets half a tablet with his food in the evening when we look after him.")]),
    "People/Alaric Penn.md": ({"tags": ["person"]}, [
        ("Who", "Bookkeeper for the studio since 2021. Charges by the hour, 62."),
        ("Wishes", "Receipts sorted by month and not by shop. Nothing on thermal paper: it fades.")]),
    "People/Isolde Carrow.md": ({"tags": ["person"]}, [
        ("Who", "Weaver. Shares the market stall with us and brings the tent."),
        ("Agreement", "She pays two fifths of the stall fee, because her table is the smaller one.")]),
    "People/Benedikt Rao.md": ({"tags": ["person"]}, [
        ("Who", "Photographer. We met at the harbour school."),
        ("Moves", "He leaves for Lisbon in the spring for good, so the pictures must be done before.")]),
    "People/Wendeline Oss.md": ({"tags": ["person", "boat"]}, [
        ("Who", "Teaches at the harbour school. Forty years at sea, most of them on tugs."),
        ("Advice", "Her rule for fog: stop, sound, and wait. Nobody was ever late for a grave.")]),
    "People/Leopold Marsh.md": ({"tags": ["person"]}, [
        ("Who", "Trade counter at the clay supplier. Keeps back the cracked bags for us at a third off."),
        ("Holidays", "Away for the whole of August. His stand-in does not know about the discount.")]),
    "People/Dorothea Quill.md": ({"tags": ["person"]}, [
        ("Who", "Runs the garage on Mill Lane. Plays the cello."),
        ("Van", "She says the clutch will not see another winter. Reckon with 700.")]),
    "Meetings/Boat owners in January.md": ({"tags": ["boat", "meeting"]}, [
        ("Decided", "New sails are put off for a year. The money goes into the hull first."),
        ("Tasks", "Casimir looks at the mast step. Junia pays the harbour. I paint the cabin.")]),
    "Meetings/Boat owners in September.md": ({"tags": ["boat", "meeting"]}, [
        ("Decided", "Whoever sails last each week fills the tank. A guest pays nothing, but washes the deck.")]),
    "Meetings/Site committee.md": ({"tags": ["garden", "meeting"]}, [
        ("Decided", "The fee for a plot rises to 58 a year. The hedge along the railway is cut by everybody on the first Saturday of March.")]),
    "Meetings/Bank.md": ({"tags": ["studio", "meeting"]}, [
        ("Result", "They would lend 5,000 over four years at 5.9 percent. We said no for now and pay out of savings.")]),
    "Daily/2026-03-14.md": ({}, [
        ("Log", "Fired the last load before the clean. The shelf at the back cracked right through, nine bowls lost. Ordered two new shelves.")]),
    "Daily/2026-04-02.md": ({}, [
        ("Log", "The mast is up again. Wind from the west all day, nobody went out. Found the lost winch handle in the bilge.")]),
    "Daily/2026-05-21.md": ({}, [
        ("Log", "Signed for the kiln at noon. It comes on 30 June between eight and ten. Two people must be there to receive it.")]),
    "Daily/2026-06-30.md": ({}, [
        ("Log", "The kiln is in. One corner of the lid was chipped, photographed and reported. They send a new lid within a month.")]),
    "Daily/2026-07-19.md": ({}, [
        ("Log", "Test firing at last. All three zones within four degrees. Opened too early, one mug sang and split.")]),
    "Daily/2026-08-08.md": ({}, [
        ("Log", "Twelve litres of beans. Gave half to the kitchen on Tanner Street. Blight on the tomatoes in bed two, pulled them all out.")]),
    "Daily/2026-09-12.md": ({}, [
        ("Log", "Market day. Took 1,130 in all. The jars were gone by eleven. Rain from three.")]),
    "Daily/2026-10-05.md": ({}, [
        ("Log", "Passed the written part with 36 right. The night entry is on the 23rd, meet at the fuel dock at seven.")]),
    "Daily/2026-02-03.md": ({}, [
        ("Log", "First day of the yearly clean. Found the missing sieve behind the wheel. Threw out the old plaster.")]),
    "Daily/2026-11-28.md": ({}, [
        ("Log", "Snow. The pipe to the studio sink froze. Lagged it with an old blanket until a plumber can come.")]),
}


def Q(kind, ask, *gold):
    return {"kind": kind, "ask": ask, "gold": list(gold)}


_D = "Daily/2026-"
QUESTIONS = [
    Q("named", "What is the recipe for Tidewater blue?", ("Reference/Tidewater blue.md", "Recipe")),
    Q("named", "Which stall do we have at the autumn market?", ("Projects/Autumn market.md", "Stall")),
    Q("named", "What does error E4 on the kiln mean?", ("Reference/First aid for the kiln.md", "Error E4")),
    Q("named", "What are the opening hours of the studio?", ("Areas/Studio.md", "Opening hours")),
    Q("named", "How do I feed the sourdough starter?", ("Reference/Sourdough.md", "Starter")),
    Q("named", "What size are the winter tyres for the van?", ("Reference/Winter tyres.md", "Van")),
    Q("named", "What does Pellworm Yard charge for lifting out?", ("Reference/Pellworm Yard.md", "Prices")),
    Q("named", "What was decided at the site committee?", ("Meetings/Site committee.md", "Decided")),
    Q("named", "What fuel mix does the engine of Marigold need?", ("Areas/Marigold.md", "Engine")),
    Q("named", "What is our customer number at Fenwick Clay Works?", ("Reference/Fenwick Clay Works.md", "Contact")),

    Q("other", "Which medicine must a doctor never give me?", ("Areas/Health.md", "Allergies")),
    Q("other", "How long may I knead before I have to rest?", ("Areas/Health.md", "Back")),
    Q("other", "Which colour did we use in the corridor?", ("Areas/House.md", "Paint")),
    Q("other", "What should I do if the electricity fails during a burn?", ("Reference/First aid for the kiln.md", "Power cut")),
    Q("other", "How much would it cost to learn throwing with us as a novice?", ("Reference/Course for beginners.md", "Price")),
    Q("other", "How do I keep my flower bulbs alive through winter?", ("Reference/Dahlias.md", "Lifting")),
    Q("other", "How much change should we carry for customers?", ("Projects/Autumn market.md", "Money box")),
    Q("other", "Did we borrow anything for the oven?", ("Meetings/Bank.md", "Result")),
    Q("other", "How do I get a nice shot of a vase?", ("Reference/Camera settings.md", "Pots on white")),
    Q("other", "What must I score to become a certified sailor?", ("Projects/Harbour course.md", "Exam")),

    Q("linked", "How do I reach the electrician who connects the new kiln?", ("Projects/Kiln replacement.md", "Electrician"), ("People/Tavish Moor.md", "Reaching him")),
    Q("linked", "How is our best glaze so far fired?", ("Projects/Glaze library.md", "Best so far"), ("Reference/Tidewater blue.md", "Firing")),
    Q("linked", "When must we book the yard that lifts out Marigold?", ("Areas/Marigold.md", "Lifting out"), ("Reference/Pellworm Yard.md", "Booking")),
    Q("linked", "When is the landlord of the studio away?", ("Areas/Studio.md", "Rent"), ("People/Ottilie Brandt.md", "Who")),
    Q("linked", "When is the birthday of the one who keeps the boat's kitty?", ("Areas/Money.md", "Accounts"), ("People/Junia Veld.md", "Birthday")),
    Q("linked", "What does the person who shares our market stall pay?", ("Projects/Autumn market.md", "Stall"), ("People/Isolde Carrow.md", "Agreement")),
    Q("linked", "By when must the website photos be finished?", ("Projects/Website relaunch.md", "Photos"), ("People/Benedikt Rao.md", "Moves")),
    Q("linked", "When does the clay supplier for the studio have to get the order?", ("Areas/Studio.md", "Clay"), ("Reference/Fenwick Clay Works.md", "Ordering")),
    Q("linked", "How does the man who does our tax return want the receipts?", ("Areas/Money.md", "Tax"), ("People/Alaric Penn.md", "Wishes")),
    Q("linked", "What advice does the teacher of the harbour course give for fog?", ("Projects/Harbour course.md", "Course"), ("People/Wendeline Oss.md", "Advice")),

    Q("date", "What happened in the studio on 14 March?", (_D + "03-14.md", "Log")),
    Q("date", "What did I write on the 2nd of April?", (_D + "04-02.md", "Log")),
    Q("date", "When does the kiln arrive?", (_D + "05-21.md", "Log")),
    Q("date", "What was wrong with the kiln on June 30?", (_D + "06-30.md", "Log")),
    Q("date", "How did the test firing go in July?", (_D + "07-19.md", "Log")),
    Q("date", "What did I harvest on August 8?", (_D + "08-08.md", "Log")),
    Q("date", "How much did we take on market day in September?", (_D + "09-12.md", "Log")),
    Q("date", "When is the practical exam, the night entry?", (_D + "10-05.md", "Log")),
    Q("date", "What did I find on 3 February?", (_D + "02-03.md", "Log")),
    Q("date", "What froze at the end of November?", (_D + "11-28.md", "Log")),

    Q("person", "What can Casimir not eat?", ("People/Casimir Holt.md", "Food")),
    Q("person", "What are the names of Casimir's children?", ("People/Casimir Holt.md", "Family")),
    Q("person", "What does Ottilie Brandt collect?", ("People/Ottilie Brandt.md", "Likes")),
    Q("person", "What does Tavish still have of ours?", ("People/Tavish Moor.md", "Owes")),
    Q("person", "What medicine does Perpetua's cat get?", ("People/Perpetua Lind.md", "Cat")),
    Q("person", "How much does Alaric Penn charge?", ("People/Alaric Penn.md", "Who")),
    Q("person", "When is Leopold on holiday?", ("People/Leopold Marsh.md", "Holidays")),
    Q("person", "What did Dorothea say about the van?", ("People/Dorothea Quill.md", "Van")),
    Q("person", "What is Junia's job?", ("People/Junia Veld.md", "Who")),
    Q("person", "Where does Casimir work?", ("People/Casimir Holt.md", "Who")),

    Q("absent", "What is the wifi password of the studio?"),
    Q("absent", "When did we buy the potter's wheel?"),
    Q("absent", "What is Junia's phone number?"),
    Q("absent", "Which wine did we drink at the wedding?"),
    Q("absent", "What did the dentist say?"),
    Q("absent", "How many bee hives are on the garden plot?"),
    Q("absent", "What is the plan for the trip to Norway?"),
    Q("absent", "What does Casimir's sister do?"),
    Q("absent", "How much was the sail repair in 2024?"),
    Q("absent", "Which piano pieces am I learning?"),
]

# Filler: what the rest of the notes is made of. No answer to a question may stand here (scripts/test_vault_exam.py).
_THINGS = {
    "studio": ["the wheel", "a batch of mugs", "the slab roller", "the drying rack", "the reclaim bucket", "a tray of handles", "the glaze shelf", "the kiln room", "a set of bowls",
               "the wedging table", "the stamp", "the packing paper", "a commission for tea cups", "the window display", "the clay store", "the big sieve"],
    "garden": ["the compost", "the bean poles", "the raspberry canes", "the cold frame", "a row of leeks", "the shed door", "the wheelbarrow", "the slug traps", "the pea netting", "the paths",
               "the seed box", "the rhubarb", "the apple cordon", "the squash", "the tool rack", "the water butt"],
    "boat": ["the bilge pump", "the mainsheet", "the fenders", "the cabin cushions", "the anchor chain", "the tiller", "the compass light", "the varnish", "the rigging", "the chart table",
             "the oars", "the cover", "the jib", "the mooring lines", "the locker lid", "the bow roller"],
    "home": ["the kitchen table", "the back gate", "the washing machine", "the bookshelf", "the stair light", "the letter box", "the attic", "the bicycle", "the curtains", "the oven door",
             "the coat rack", "the garden chairs", "the radio", "the freezer", "the front step", "the lamp"],
    "reading": ["the second chapter", "the part about rivers", "the narrator", "the letters", "the map at the front", "the translation", "the long middle", "the ending", "the footnotes",
                "the brother's story", "the storm scene", "the first page", "the portrait", "the index", "the old captain", "the village"],
}
_DID = ["Looked again at", "Spent an hour on", "Put off", "Talked about", "Cleaned", "Moved", "Made a list for", "Measured", "Thought about", "Finished", "Started on", "Wrote down what is missing for",
        "Compared two ways to do", "Asked around about", "Took a picture of", "Was not happy with"]
_THEN = ["and it took longer than planned", "which can wait until next week", "and it looks better now", "because the weather was no help", "and somebody should check it again",
         "but the first try did not hold", "so there is one thing less to do", "and left the rest for the weekend", "which nobody had done for months", "and wrote the size on the lid",
         "with the good tools for once", "and stopped when it got dark", "after a long tea", "while the radio was on", "and it was worth the trouble", "but I would do it differently next time"]
_MORE = ["It is a small job, but it has to be done in the right order.", "The simple way is good enough here.", "Two hands are better than one for this.", "Nothing was broken, only worn.",
         "There is enough left for the next time.", "This is the third time, so it needs a proper answer.", "The cheap one lasted a year, the good one is still fine.", "Write it down at once, or it is gone.",
         "It went well until lunch.", "Better to begin early and stop early.", "The notes from last year were a help.", "A quiet day, and more got done than usual.",
         "Half of it could be thrown away.", "It is worth asking before buying a new one.", "The order does not matter much.", "Keep the old one until the new one works."]
_HEADS = ["Notes", "Later", "Open points", "What went well", "Next", "Background", "Small things", "Ideas", "To look at", "Tidying up"]
_BOOKS = ["The Salt Road", "A House of Reeds", "Nine Winters", "The Ferryman's Ledger", "Glass Harbour", "Letters from Ansgar", "The Quiet Tower", "Hollow Hill", "The Cartographer's Aunt", "Low Tide",
          "An Orchard in Two Parts", "The Bell Diver"]
_DISHES = ["Lentil soup", "Plum tart", "Flat bread with onions", "Smoked fish pie", "Potato salad", "Barley stew", "Apple cake", "Pickled beetroot", "Roast squash", "Oat biscuits"]
_PIECES = ["Tall mugs", "Berry bowls", "Oil bottles", "Butter dishes", "Tea bowls", "Plant pots", "Soap dishes", "Serving plates", "Bud vases", "Egg cups", "Garlic jars", "Lanterns"]
_JOBS = ["Shed roof", "Back gate", "Bicycle", "Attic", "Washing line", "Letter box", "Cold frame", "Bean poles", "Anchor locker", "Cabin cushions", "Tool rack", "Garden chairs"]


def _filler(rng, theme: str, sentences: int) -> str:
    out = []
    for _ in range(sentences):
        out.append(f"{rng.choice(_DID)} {rng.choice(_THINGS[theme])} {rng.choice(_THEN)}." if rng.random() < 0.7 else rng.choice(_MORE))
    return " ".join(out)


def _theme(path: str, meta: dict) -> str:
    tags = " ".join(meta.get("tags", [])) + path
    return next((t for t, words in (("boat", "boat Marigold"), ("garden", "garden plot"), ("reading", "Books"), ("home", "home private person car kitchen House")) if any(w in tags for w in words.split())), "studio")


def _note(meta: dict, sections: list) -> str:
    lines = []
    if meta:
        lines = ["---"] + [f"{k}: [{', '.join(v)}]" if isinstance(v, list) else f"{k}: {v}" for k, v in meta.items()] + ["---", ""]
    for heading, text in sections:
        lines += ([f"## {heading}", ""] if heading else []) + [text, ""]
    return "\n".join(lines)


def notes() -> dict[str, str]:
    """path -> text, 200 of them, the same each time."""
    rng = random.Random(277)
    out = {}
    for path, (meta, sections) in FACTS.items():
        theme, mixed = _theme(path, meta), list(sections)
        if path != "Vault Index.md":
            # A fact stands among other sentences, as in a real note, not alone under its heading.
            mixed = [(head, " ".join(filter(None, (_filler(rng, theme, rng.randint(0, 6)), text, _filler(rng, theme, rng.randint(2, 10)))))) for head, text in mixed]
            for head in rng.sample(_HEADS, rng.randint(2, 5)):
                mixed.insert(rng.randint(1, len(mixed)), (head, _filler(rng, theme, rng.randint(8, 34))))
        out[path] = _note(meta, mixed)

    def add(path, meta, theme, count, first=""):
        parts = [("", first)] if first else []
        parts += [(head, _filler(rng, theme, rng.randint(10, 40))) for head in rng.sample(_HEADS, count)]
        out[path] = _note(meta, parts)
    for title in _BOOKS:
        add(f"Books/{title}.md", {"tags": ["book"]}, "reading", rng.randint(3, 6))
    for title in _DISHES:
        add(f"Recipes/{title}.md", {"tags": ["kitchen"]}, "home", 2, "See also [[Sourdough]].")
    for title in _PIECES:
        add(f"Studio log/{title}.md", {"tags": ["studio"]}, "studio", rng.randint(3, 6), "Part of [[Studio]], glazed from the [[Glaze library]].")
    for title in _JOBS:
        add(f"Jobs/{title}.md", {"tags": ["home"]}, "boat" if title in ("Anchor locker", "Cabin cushions") else "garden" if title in ("Cold frame", "Bean poles") else "home", rng.randint(2, 5))
    day, links = date(2026, 1, 5), ["[[Studio]]", "[[Garden plot]]", "[[Marigold]]", "[[House]]", "[[Kiln replacement]]", "[[Glaze library]]"]
    while len(out) < 200:
        path = f"Daily/{day.isoformat()}.md"
        if path not in out:
            add(path, {}, rng.choice(["studio", "studio", "garden", "boat", "home"]), rng.randint(1, 4), f"Mostly {rng.choice(links)} today.")
        day += timedelta(days=rng.choice([2, 3, 3, 4]))
    return out


def many(count: int) -> dict[str, str]:
    """The same 200 and more like them, for how long a search takes: earlier years' daily notes and logs."""
    out, rng, n = notes(), random.Random(5000), 0
    themes, links = list(_THINGS), [Path(p).stem for p in FACTS]
    while len(out) < count:
        n += 1
        theme = rng.choice(themes)
        path = f"Daily/{date(2025, 12, 31) - timedelta(days=n)}.md" if n % 2 else f"Archive/{theme}/{rng.choice(_JOBS + _PIECES + _DISHES)} {n}.md"
        out[path] = _note({"tags": [theme]}, [("", f"Mostly [[{rng.choice(links)}]] and [[{rng.choice(links)}]].")]
                          + [(head, _filler(rng, theme, rng.randint(10, 40))) for head in rng.sample(_HEADS, rng.randint(2, 5))])
    return out


def write(folder, made: dict[str, str] | None = None) -> list[str]:
    """The vault on disk. File times go up with the path's order, so that nothing depends on when the exam runs."""
    made = made or notes()
    for i, (path, text) in enumerate(sorted(made.items())):
        file = Path(folder) / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(text, encoding="utf-8", newline="\n")
        os.utime(file, (1_790_000_000 + i * 60,) * 2)
    return sorted(made)


def passage(path: str, heading: str) -> str:
    """The words that answer, as they stand in that note among others."""
    return next(text for head, text in FACTS[path][1] if head == heading)
