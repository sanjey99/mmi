#!/usr/bin/env python3
"""Write a private, transactional MMI_171–MMI_200 import to stdout."""

import argparse
import hashlib
import json
from pathlib import Path
import zipfile

from generate_import import map_difficulty, read_shared_strings, read_worksheet, sha256_file, to_records

SOURCE_HASH = '0e00a7d708bc1e3ec034e6f6666ff91fea4411a4931363044bc0d75ebac066f7'
STATION_IDS = tuple(f'MMI_{number}' for number in range(171, 201))


def exact_rows(rows, field, ids):
    expected = set(ids)
    matching = [row for row in rows if row[field] in expected]
    keyed = {row[field]: row for row in matching}
    if set(keyed) != expected or len(matching) != len(expected):
        raise ValueError(f'Missing or duplicate workbook rows for {field}')
    return keyed


def text_value(value, maximum):
    if not 1 <= len(value.strip()) <= maximum or '\0' in value:
        raise ValueError('Missing or invalid source text')
    return value


def load_stations(path):
    if sha256_file(path) != SOURCE_HASH:
        raise ValueError('The workbook does not match the verified Oxbridge source')
    with zipfile.ZipFile(path) as workbook:
        strings = read_shared_strings(workbook)
        stations, prompts, criteria = [
            [row for _, row in to_records(read_worksheet(workbook, index, strings))[0]]
            for index in (2, 3, 4)
        ]
    station_rows = exact_rows(stations, 'station_id', STATION_IDS)
    result = []
    for station_id in STATION_IDS:
        station = station_rows[station_id]
        if (station['category'] != 'Oxbridge' or station['status'] != 'draft'
                or float(station['prep_time_sec']) != 60 or station['image_url']):
            raise ValueError(f'Unexpected source station metadata for {station_id}')
        tags = sorted(tag.strip().lower() for tag in station['uni_tags'].split(','))
        if tags != ['cambridge', 'oxford']:
            raise ValueError(f'Unexpected university tags for {station_id}')
        sub_questions = exact_rows(
            [row for row in prompts if row['station_id'] == station_id],
            'sub_q_id',
            [f'{station_id}_Q{order}' for order in range(1, 6)],
        )
        questions = [load_prompt(sub_questions[f'{station_id}_Q{order}'], order, criteria) for order in range(1, 6)]
        result.append({
            'station_id': station_id,
            'category': 'oxbridge',
            'topic': text_value(station['topic'], 100),
            'difficulty': map_difficulty(station['difficulty']),
            'uni_tags': tags,
            'scenario_text': text_value(station['scenario_text'], 10000),
            'questions': questions,
        })
    return result


def load_prompt(prompt, order, criteria):
    prompt_id = prompt['sub_q_id']
    if float(prompt['order']) != order or float(prompt['time_limit_sec']) != 180 or prompt['model_answer_cached']:
        raise ValueError(f'Unexpected source prompt metadata for {prompt_id}')
    marking_rows = exact_rows(
        [row for row in criteria if row['sub_q_id'] == prompt_id],
        'criterion_id',
        [f'{prompt_id}_C{index}' for index in range(1, 5)],
    )
    rubric = []
    for index in range(1, 5):
        row = marking_rows[f'{prompt_id}_C{index}']
        weight = float(row['weight'])
        if weight not in (1, 2, 3):
            raise ValueError(f'Unexpected source weight for {row["criterion_id"]}')
        rubric.append({
            'criterion_id': row['criterion_id'],
            'order_num': index,
            'bullet_text': text_value(row['bullet_text'], 2000),
            'source_weight': int(weight),
            'domain': text_value(row['domain'], 100),
        })
    return {
        'sub_q_id': prompt_id,
        'order_num': order,
        'question_text': text_value(prompt['question_text'], 10000),
        'criteria': rubric,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('workbook', type=Path)
    parser.add_argument('--publish', action='store_true', help='Make the verified batch available for practice')
    args = parser.parse_args()
    payload = json.dumps(load_stations(args.workbook), ensure_ascii=False, separators=(',', ':'))
    if '$mmi_payload$' in payload:
        raise ValueError('Workbook contains the SQL payload delimiter')
    template = Path(__file__).with_name('import_oxbridge.sql').read_text(encoding='utf-8')
    artifact_hash = hashlib.sha256(payload.encode()).hexdigest()
    header, footer = template.split('-- WORKBOOK_PAYLOAD --', maxsplit=1)
    print(
        header.replace('WORKBOOK_SHA256', SOURCE_HASH).replace('PAYLOAD_SHA256', artifact_hash)
        .replace('IMPORT_STATUS', 'published' if args.publish else 'draft')
        + '$mmi_payload$' + payload + '$mmi_payload$' + footer,
        end='',
    )


if __name__ == '__main__':
    main()
