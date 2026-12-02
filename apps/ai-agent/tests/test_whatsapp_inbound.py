"""Testes do adapter de entrada do webhook (formato simulado e real da Meta)."""

import json

from src.services.whatsapp_inbound import extract_account_events, parse_inbound


def _body(payload: dict) -> bytes:
    return json.dumps(payload).encode()


def test_simulated_payload():
    result = parse_inbound(
        _body({"phone": "+5519993987410", "message": "gastei 100 no mercado", "message_id": "m1"})
    )
    assert len(result) == 1
    assert result[0].phone == "+5519993987410"
    assert result[0].message == "gastei 100 no mercado"
    assert result[0].message_id == "m1"


def test_meta_text_message():
    payload = {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "changes": [
                    {
                        "field": "messages",
                        "value": {
                            "messages": [
                                {
                                    "from": "5519993987410",
                                    "id": "wamid.ABC",
                                    "timestamp": "1718900000",
                                    "type": "text",
                                    "text": {"body": "recebi 2500 de salário"},
                                }
                            ]
                        },
                    }
                ]
            }
        ],
    }
    result = parse_inbound(_body(payload))
    assert len(result) == 1
    assert result[0].phone == "5519993987410"
    assert result[0].message == "recebi 2500 de salário"
    assert result[0].message_id == "wamid.ABC"
    assert result[0].timestamp == 1718900000


def test_meta_audio_message():
    payload = {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "changes": [
                    {
                        "value": {
                            "messages": [
                                {
                                    "from": "5519993987410",
                                    "id": "wamid.AUD",
                                    "type": "audio",
                                    "audio": {"id": "media-123", "mime_type": "audio/ogg"},
                                }
                            ]
                        }
                    }
                ]
            }
        ],
    }
    result = parse_inbound(_body(payload))
    assert len(result) == 1
    assert result[0].kind == "audio"
    assert result[0].media_id == "media-123"
    assert result[0].media_mime == "audio/ogg"
    assert result[0].message_id == "wamid.AUD"


def test_meta_image_message_with_caption():
    payload = {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "changes": [
                    {
                        "value": {
                            "messages": [
                                {
                                    "from": "5519993987410",
                                    "id": "wamid.IMG",
                                    "type": "image",
                                    "image": {
                                        "id": "media-img",
                                        "mime_type": "image/jpeg",
                                        "caption": "almoço",
                                    },
                                }
                            ]
                        }
                    }
                ]
            }
        ],
    }
    result = parse_inbound(_body(payload))
    assert len(result) == 1
    assert result[0].kind == "image"
    assert result[0].media_id == "media-img"
    assert result[0].caption == "almoço"


def test_meta_video_is_unsupported():
    payload = {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "changes": [
                    {
                        "value": {
                            "messages": [
                                {"from": "5519993987410", "id": "wamid.VID", "type": "video"}
                            ]
                        }
                    }
                ]
            }
        ],
    }
    result = parse_inbound(_body(payload))
    assert len(result) == 1
    assert result[0].kind == "unsupported"
    assert result[0].raw_type == "video"


def test_meta_status_event_is_ignored():
    payload = {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "changes": [
                    {
                        "field": "messages",
                        "value": {"statuses": [{"id": "wamid.X", "status": "delivered"}]},
                    }
                ]
            }
        ],
    }
    assert parse_inbound(_body(payload)) == []


def test_meta_non_text_message_is_ignored():
    payload = {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "changes": [
                    {
                        "value": {
                            "messages": [
                                {"from": "5519993987410", "id": "wamid.Y", "type": "image"}
                            ]
                        }
                    }
                ]
            }
        ],
    }
    assert parse_inbound(_body(payload)) == []


def test_invalid_body_returns_empty():
    assert parse_inbound(b"not json") == []


def test_account_event_name_update_is_extracted_and_not_a_message():
    payload = {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "id": "123",
                "changes": [
                    {
                        "field": "phone_number_name_update",
                        "value": {
                            "display_phone_number": "5519989508042",
                            "decision": "REJECTED",
                            "requested_verified_name": "Zeloo",
                            "rejection_reason": "NAME_NOT_CONSISTENT",
                        },
                    }
                ],
            }
        ],
    }
    body = _body(payload)
    assert parse_inbound(body) == []
    [event] = extract_account_events(body)
    assert event.field == "phone_number_name_update"
    assert event.value == payload["entry"][0]["changes"][0]["value"]
    assert event.waba_id == "123"


def test_account_events_skip_messages_and_bad_input():
    payload = {
        "object": "whatsapp_business_account",
        "entry": [{"changes": [{"field": "messages", "value": {"statuses": []}}, "x"]}, "y"],
    }
    assert extract_account_events(_body(payload)) == []
    assert extract_account_events(b"not json") == []
    assert extract_account_events(b"[]") == []
