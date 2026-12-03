#!/usr/bin/env python3
"""Convert the participant-wide Google Sheet CSV to the scorer's trial-row CSV."""
import argparse
import csv
import re
from pathlib import Path

COLUMNS = ['kit_id', 'rater_id', 'list', 'trial_id', 'position', 'choice',
           'wrong_instrument', 'fluency', 'plays_A', 'plays_B', 'time', 'submitted_at']
FIELDS = ['trial_id', 'choice', 'wrong_instrument', 'fluency', 'plays_A', 'plays_B', 'time']


def trial_rows(rows, include_in_progress=False, include_tests=False):
    """Yield valid trial records; completed participants must have all 20."""
    for participant in rows:
        if not include_tests and re.match(r'^TEST', participant.get('rater_id', ''), re.IGNORECASE):
            continue
        status = participant.get('status', '')
        if status != 'completed' and not (include_in_progress and status == 'in_progress'):
            continue
        completed = []
        for position in range(1, 21):
            prefix = f'trial_{position:02d}_'
            answer = {field: participant.get(prefix + field, '') for field in FIELDS}
            try:
                fluency = int(answer['fluency'])
                plays_a = int(answer['plays_A'])
                plays_b = int(answer['plays_B'])
            except (ValueError, TypeError):
                continue
            if (answer['trial_id'] and answer['choice'] in ('A', 'B', 'cannot_tell')
                    and answer['wrong_instrument'] in ('yes', 'no') and 1 <= fluency <= 5
                    and plays_a >= 1 and plays_b >= 1 and answer['time']):
                completed.append(dict(kit_id=participant['kit_id'], rater_id=participant['rater_id'],
                                      list=participant['list'], position=position,
                                      submitted_at=participant.get('submitted_at', ''), **answer))
        if status == 'completed' and len(completed) != 20:
            raise ValueError(f"Participant {participant.get('rater_id', '')} is marked completed but has {len(completed)} valid trials.")
        yield from completed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('input_csv', type=Path)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--include-in-progress', action='store_true', help='Also export valid completed trials from unfinished sessions.')
    parser.add_argument('--include-tests', action='store_true', help='Include IDs beginning with TEST; excluded by default.')
    args = parser.parse_args()
    if args.out.resolve() == args.input_csv.resolve():
        parser.error('Choose a separate output file; the source export must be preserved.')
    with args.input_csv.open(encoding='utf-8-sig', newline='') as stream:
        reader = csv.DictReader(stream)
        required = {'kit_id', 'rater_id', 'list', 'status'} | {f'trial_{number:02d}_{field}' for number in range(1, 21) for field in FIELDS}
        if not required.issubset(reader.fieldnames or []):
            parser.error('The input must be a CSV export of the participant-wide Responses tab.')
        output = list(trial_rows(reader, args.include_in_progress, args.include_tests))
    with args.out.open('w', encoding='utf-8', newline='') as stream:
        writer = csv.DictWriter(stream, fieldnames=COLUMNS)
        writer.writeheader()
        writer.writerows(output)
    print(f'Exported {len(output)} trial rows for {len({row["rater_id"] for row in output})} participants to {args.out}')


if __name__ == '__main__':
    main()
