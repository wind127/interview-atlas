"""Entirely fictional, text-only interviews about a garden booking service."""


def _session(code, name, date, summary, rows):
    segments, cards = [], []
    for n, (topic, category, q, a, note) in enumerate(rows):
        t = 36 + n * 104
        segments.extend([
            dict(start=t, end=t+6, text="Q: " + q),
            dict(start=t+7, end=t+30, text="A: " + a),
        ])
        cards.append(dict(t=t, q=q, a=a, note=note, category=category, topic=topic))
    return dict(id=code, name=name, date=date, summary=summary, cards=cards,
                audio=None, segments=segments, method="fictional", source="demo")


def demo_sessions():
    return [
        _session("01ad9420ae10", "Orchid · Backend", "2026-03-04",
                 "The design was clear. Bring the measurement method to the next interview.", [
            ("Search latency", "projects",
             "How did you make garden search faster?",
             "I added a covering index and cut search latency by 60%.",
             "Was that a median or a tail latency? Check the benchmark before quoting 60%."),
            ("Reservation races", "scenarios",
             "What stops two people booking the last plot?",
             "We check availability before saving a booking.",
             "Walk through two simultaneous reads. Make the write conditional on availability."),
            ("Index order", "fundamentals",
             "Which column comes first in your index?",
             "I put the garden ID before the date because we filter by garden and scan a date range.",
             "Show an example query and explain what changes for a search across all gardens."),
            ("Merging time slots", "coding",
             "How would you combine overlapping visits?",
             "I sort the visits by start time and extend the last interval when they overlap.",
             "Define the boundary rule for two visits that touch. Give the sorting cost."),
        ]),
        _session("0431b772bd24", "Clover · Platform", "2026-03-15",
                 "Found a mismatch in the latency figures. Recheck the units and test conditions.", [
            ("Search latency", "projects",
             "What did the performance test show?",
             "Search fell from 250 ms to 150 ms at p95 after the index change.",
             "That is a 40% drop. Reconcile it with the earlier 60% claim before reusing either figure."),
            ("Reservation races", "scenarios",
             "How do you handle a burst of booking requests?",
             "A conditional update decrements the count only when it is positive. I check the affected row count.",
             "Explain how the booking record and the decrement commit together."),
            ("Retry safety", "scenarios",
             "What if the client retries after a timeout?",
             "A unique request ID lets me return the first booking on retry.",
             "Consider a caller reusing an ID with a different payload."),
            ("Team decisions", "behavioral",
             "Tell me about a disagreement with a teammate.",
             "We disagreed on adding a cache, so I proposed comparing an index change against the cache.",
             "State what the team chose and which evidence changed your mind."),
        ]),
        _session("0b982de45123", "Willow · Systems", "2026-04-02",
                 "Separated latency percentiles and explained the load test. Rehearse the rollback story.", [
            ("Search latency", "projects",
             "How did you verify the speedup?",
             "I replayed the same workload on both builds. Median latency fell from 100 to 40 ms. The p95 fell from 250 to 150 ms.",
             "Lead with p95 down 40%, then explain why the median improved by 60%. Keep the run settings handy."),
            ("Retry safety", "scenarios",
             "How would you test a lost response?",
             "I would drop the reply after commit and retry the same request. The test should find one booking.",
             "Add a second assertion for the remaining plot count."),
            ("Merging time slots", "coding",
             "Can you merge slots if the inputs are already sorted?",
             "Yes. I keep one open interval and emit it whenever the next visit starts at or after its end.",
             "State the half-open convention, linear time and constant working space."),
            ("Incident response", "behavioral",
             "What did you do during the rollout?",
             "I tracked slow requests while my teammate watched the database.",
             "Name a rollback threshold and who had authority to stop the rollout."),
        ]),
    ]
