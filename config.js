// ============================================================
// config.js - FINAL v7
// ============================================================

module.exports = {
    // Public Office Dashboard URL. Set this to the current Cloudflare Tunnel URL.
    // Example: https://your-name.trycloudflare.com
    OFFICE_DASHBOARD_PUBLIC_URL: process.env.OFFICE_DASHBOARD_PUBLIC_URL || '',


    // ========================================================
    // INTERNAL / WORK GROUPS
    // ========================================================

    MAIN_GROUP_ID: '120363429732077636@g.us',
    FORMAT_GROUP_ID: '',
    // Every submitted Format is also sent to this Office number.
    FORMAT_OFFICE_NUMBER: '8801747697869',
    IDENTITY_COUNT_DB_FILE: 'identity_counts.json',

    WORK_GROUP_IDS: [
        '120363429732077636@g.us',
        '120363429308398563@g.us',
        '120363408713882688@g.us',
        '120363418189243977@g.us'
    ],

    FORMAT_GROUP_NAME: '',
    DOCUMENT_LOG_GROUP_ID: '120363429732077636@g.us',

    // ========================================================
    // DOCUMENT RULES
    // ========================================================

    MAX_DOCUMENTS: 6,
    DOCUMENT_BATCH_WAIT_MODE: 'IMMEDIATE',
    MEDIA_DOWNLOAD_RETRIES: 10,
    DOCUMENT_BATCH_WAIT_MS: 4000,
    // Application and Format document intake windows.
    APPLICATION_DOCUMENT_WINDOW_MS: 180000,
    FORMAT_DOCUMENT_WINDOW_MS: 180000,

    // ========================================================
    // TEXT -> JSON CONVERTER
    // ========================================================
    TEXT_TO_JSON_ENABLED: true,
    JSON_KEEP_UNKNOWN: false,
    JSON_REPLY_MAX_CHARS: 5500,

    // JSON address presets. Fill these with your preferred addresses.
    // A selected preset is copied into birthPlace, permanentAddress and
    // presentAddress when the user converts text to JSON. Any section can
    // be different if needed.
    JSON_ADDRESS_PRESETS: [
        {
                "id": "1",
                "name": "অঞ্চল - ৭",
                "permanentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "৭৩",
                        "area": "অঞ্চল - ৭",
                        "postOfficeBn": "বাসাবো-১২১৪",
                        "postOfficeEn": "Basabo-1214",
                        "villageBn": "দক্ষিণগাঁও",
                        "villageEn": "Dakhingaon",
                        "houseRoadBn": "",
                        "houseRoadEn": "",
                        "postCode": "1214"
                },
                "presentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "৭৩",
                        "area": "অঞ্চল - ৭",
                        "postOfficeBn": "বাসাবো-১২১৪",
                        "postOfficeEn": "Basabo-1214",
                        "villageBn": "দক্ষিণগাঁও",
                        "villageEn": "Dakhingaon",
                        "houseRoadBn": "",
                        "houseRoadEn": "",
                        "postCode": "1214"
                }
        },
        {
                "id": "2",
                "name": "অঞ্চল - ০৯",
                "permanentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "৬৩",
                        "area": "অঞ্চল - ০৯",
                        "postOfficeBn": "দনিয়া-১২৩৬",
                        "postOfficeEn": "Donia-1236",
                        "villageBn": "শেখদী",
                        "villageEn": "Sekdi",
                        "houseRoadBn": "",
                        "houseRoadEn": "",
                        "postCode": "1236"
                },
                "presentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "৬৩",
                        "area": "অঞ্চল - ০৯",
                        "postOfficeBn": "দনিয়া-১২৩৬",
                        "postOfficeEn": "Donia-1236",
                        "villageBn": "শেখদী",
                        "villageEn": "Sekdi",
                        "houseRoadBn": "",
                        "houseRoadEn": "",
                        "postCode": "1236"
                }
        },
        {
                "id": "3",
                "name": "অঞ্চল - ০৫",
                "permanentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "৪০",
                        "area": "অঞ্চল - ০৫",
                        "postOfficeBn": "ওয়ারী",
                        "postOfficeEn": "Wari",
                        "villageBn": "মানিক নগর",
                        "villageEn": "Maniknagar",
                        "houseRoadBn": "৬০/৩০",
                        "houseRoadEn": "60/30",
                        "postCode": ""
                },
                "presentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "৪০",
                        "area": "অঞ্চল - ০৫",
                        "postOfficeBn": "দয়াগঞ্জ",
                        "postOfficeEn": "Doyagonj",
                        "villageBn": "মানিক নগর",
                        "villageEn": "Maniknagar",
                        "houseRoadBn": "৬০/৩০",
                        "houseRoadEn": "60/30",
                        "postCode": ""
                }
        },
        {
                "id": "4",
                "name": "অঞ্চল - ৩ / আজিমপুর",
                "permanentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "২৩",
                        "area": "অঞ্চল - ৩, আজিমপুর",
                        "postOfficeBn": "পোস্তা-১২১১",
                        "postOfficeEn": "Posta-1211",
                        "villageBn": "লালবাগ",
                        "villageEn": "Lalbag",
                        "houseRoadBn": "১৭/২, ললিত মোহন দাস লেন",
                        "houseRoadEn": "17/2, Lalit Mohon Das Lane",
                        "postCode": "1211"
                },
                "presentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "২৩",
                        "area": "অঞ্চল - ৩, আজিমপুর",
                        "postOfficeBn": "পোস্তা-১২১১",
                        "postOfficeEn": "Posta-1211",
                        "villageBn": "লালবাগ",
                        "villageEn": "Lalbag",
                        "houseRoadBn": "১৭/২, ললিত মোহন দাস লেন",
                        "houseRoadEn": "17/2, Lalit Mohon Das Lane",
                        "postCode": "1211"
                }
        },
        {
                "id": "5",
                "name": "অঞ্চল - ১০",
                "permanentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "৬১",
                        "area": "অঞ্চল - ১০",
                        "postOfficeBn": "দনিয়া",
                        "postOfficeEn": "Dania",
                        "villageBn": "নয়াপাড়া",
                        "villageEn": "Nayapara",
                        "houseRoadBn": "১৫০",
                        "houseRoadEn": "150",
                        "postCode": "1236"
                },
                "presentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "৬১",
                        "area": "অঞ্চল - ১০",
                        "postOfficeBn": "দনিয়া",
                        "postOfficeEn": "Dania",
                        "villageBn": "নয়াপাড়া",
                        "villageEn": "Nayapara",
                        "houseRoadBn": "১৫০",
                        "houseRoadEn": "150",
                        "postCode": "1236"
                }
        },
        {
                "id": "6",
                "name": "অঞ্চল - ৮",
                "permanentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "৬৭",
                        "area": "অঞ্চল - ৮",
                        "postOfficeBn": "সারুলিয়া",
                        "postOfficeEn": "Sarulia",
                        "villageBn": "সারুলিয়া",
                        "villageEn": "Sarulia",
                        "houseRoadBn": "",
                        "houseRoadEn": "",
                        "postCode": ""
                },
                "presentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "৬৭",
                        "area": "অঞ্চল - ৮",
                        "postOfficeBn": "সারুলিয়া",
                        "postOfficeEn": "Sarulia",
                        "villageBn": "সারুলিয়া",
                        "villageEn": "Sarulia",
                        "houseRoadBn": "",
                        "houseRoadEn": "",
                        "postCode": ""
                }
        },
        {
                "id": "7",
                "name": "অঞ্চল - ০১",
                "permanentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "১৬",
                        "area": "অঞ্চল - ০১",
                        "postOfficeBn": "নিউমার্কেট-১২০৫",
                        "postOfficeEn": "New Market-1205",
                        "villageBn": "কনকর্ড এম্পোরিয়া ২৫৩-২৫৪ এলিফ্যান্ট রোড, কাটাবন",
                        "villageEn": "Concord Emporium 253-254 Elephant Road, Katabon",
                        "houseRoadBn": "ফ্লাট ডি-১৯",
                        "houseRoadEn": "Flat D-19",
                        "postCode": "1205"
                },
                "presentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "১৬",
                        "area": "অঞ্চল - ০১",
                        "postOfficeBn": "নিউমার্কেট-১২০৫",
                        "postOfficeEn": "New Market-1205",
                        "villageBn": "কনকর্ড এম্পোরিয়া ২৫৩-২৫৪ এলিফ্যান্ট রোড, কাটাবন",
                        "villageEn": "Concord Emporium 253-254 Elephant Road, Katabon",
                        "houseRoadBn": "ফ্লাট ডি-১৯",
                        "houseRoadEn": "Flat D-19",
                        "postCode": "1205"
                }
        },
        {
                "id": "8",
                "name": "অঞ্চল - ০২ / খিলগাঁও",
                "permanentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "১১",
                        "area": "অঞ্চল - ০২, খিলগাঁও",
                        "postOfficeBn": "শান্তিনগর-১২১৭",
                        "postOfficeEn": "Shantinagar-1217",
                        "villageBn": "শাহজাহানপুর",
                        "villageEn": "Sahjahanpur",
                        "houseRoadBn": "২০০",
                        "houseRoadEn": "200",
                        "postCode": "1217"
                },
                "presentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "১১",
                        "area": "অঞ্চল - ০২, খিলগাঁও",
                        "postOfficeBn": "শান্তিনগর-১২১৭",
                        "postOfficeEn": "Shantinagar-1217",
                        "villageBn": "শাহজাহানপুর",
                        "villageEn": "Sahjahanpur",
                        "houseRoadBn": "২০০",
                        "houseRoadEn": "200",
                        "postCode": "1217"
                }
        },
        {
                "id": "9",
                "name": "অঞ্চল - ০৬",
                "permanentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "৭৫",
                        "area": "অঞ্চল - ০৬",
                        "postOfficeBn": "সবুজবাগ-১২১৪",
                        "postOfficeEn": "Sabujbagh-1214",
                        "villageBn": "শেখের জায়গা",
                        "villageEn": "Shaker Jayga",
                        "houseRoadBn": "",
                        "houseRoadEn": "",
                        "postCode": "1214"
                },
                "presentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা দক্ষিণ সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "৭৫",
                        "area": "অঞ্চল - ০৬",
                        "postOfficeBn": "সবুজবাগ-১২১৪",
                        "postOfficeEn": "Sabujbagh-1214",
                        "villageBn": "শেখের জায়গা",
                        "villageEn": "Shaker Jayga",
                        "houseRoadBn": "",
                        "houseRoadEn": "",
                        "postCode": "1214"
                }
        },
        {
                "id": "10",
                "name": "নতুন ঠিকানা",
                "permanentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা উত্তর সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "৩৮",
                        "area": "জুন-১০",
                        "postOfficeBn": "বাড্ডা-১২১২",
                        "postOfficeEn": "BADDA-1212",
                        "villageBn": "",
                        "villageEn": "",
                        "houseRoadBn": "৬৯৮, মধ্য বাড্ডা",
                        "houseRoadEn": "698 MIDDLE BADDA",
                        "postCode": "1212"
                },
                "presentAddress": {
                        "country": "1",
                        "division": "ঢাকা",
                        "district": "ঢাকা",
                        "upazila": "ঢাকা উত্তর সিটি কর্পোরেশন",
                        "union": "",
                        "ward": "৩৮",
                        "area": "জুন-১০",
                        "postOfficeBn": "বাড্ডা-১২১২",
                        "postOfficeEn": "BADDA-1212",
                        "villageBn": "",
                        "villageEn": "",
                        "houseRoadBn": "৬৯৮, মধ্য বাড্ডা",
                        "houseRoadEn": "698 MIDDLE BADDA",
                        "postCode": "1212"
                }
        }
],


    // ========================================================
    // OFFICE INTELLIGENCE AI (separate Gemini key)
    // ========================================================
    // WhatsApp LID identity bindings for configured Office senders.
    // Zone-06 observed LID -> configured Office. Add future Office LIDs here or
    // in runtime-overrides.json without changing Customer routing.
    OFFICE_LID_OVERRIDES: {
        '26114021924982@lid': 'ZON_06'
    },

    OFFICE_AI_PROVIDER: process.env.OFFICE_AI_PROVIDER || 'xai',
    OFFICE_AI_XAI_API_KEY: process.env.OFFICE_AI_XAI_API_KEY || '',
    OFFICE_AI_XAI_MODEL: process.env.OFFICE_AI_XAI_MODEL || 'grok-4.3',
    OFFICE_AI_ENABLED: true,
    // Prefer setting OFFICE_AI_GEMINI_API_KEY in .env / Windows environment.
    // This key is intentionally separate from the React Parser Gemini key.
    OFFICE_AI_GEMINI_API_KEY: process.env.OFFICE_AI_GEMINI_API_KEY || '',
    OFFICE_AI_GEMINI_MODEL: process.env.OFFICE_AI_GEMINI_MODEL || 'gemini-3.8-flash',
    OFFICE_AI_TIMEOUT_MS: 25000,
    OFFICE_MATCH_RETENTION_MS: 5 * 24 * 60 * 60 * 1000,

    // ========================================================
    // OFFICE IMAGE -> CUSTOMER MATCHING
    // ========================================================
    OFFICE_IMAGE_MATCHING_ENABLED: true,

    // Every configured Office number is a trusted Office source.
    // Office Image/PDF ownership is matched by DOB only. The 17-digit
    // registration/reference number is completely ignored for this flow.
    OFFICE_IMAGE_MATCHING_OFFICE_IDS: [
        'ZON_09',
        'ZON_06',
        'ZON_08',
        'ZON_07',
        'ZON_03',
        'ZON_10_SOUTH',
        'NORTH'
    ],

    OFFICE_MATCH_DB_FILE: 'office-match-applications.json',
    OCR_LANGUAGES: 'eng+ben',
    OCR_PSM: 6,
    OCR_TIMEOUT_MS: 60000,
    TESSERACT_COMMAND: 'tesseract',
    PDFTOTEXT_COMMAND: 'pdftotext',
    PDFTOPPM_COMMAND: 'pdftoppm',
    PDF_TEXT_TIMEOUT_MS: 30000,
    PDF_RENDER_TIMEOUT_MS: 60000,
    PDF_OCR_DPI: 250,
    PDF_OCR_MAX_PAGES: 6,

    // Auto-send only when the DOB is exact and name confidence
    // is high enough. Ambiguous same-DOB records are never auto-sent.
    OFFICE_MATCH_NAME_THRESHOLD: 0.72,
    OFFICE_MATCH_MIN_MARGIN: 0.10,

    // Optional admin notification for ambiguous matches.
    OFFICE_MATCH_AMBIGUOUS_NOTIFY: false,
    OFFICE_MATCH_ADMIN_NUMBER: '',

    // Customer LIDs that WhatsApp Web exposes without a usable phone target.
    // Keep identity separate: this map is only for final Office -> Customer
    // certificate delivery and never controls Office routing.
    CUSTOMER_LID_TO_PHONE: {
        '94296443215928@lid': '8801939527842'
    },

    // Customer phone numbers supplied by the user are fallback delivery
    // targets only. They never act as Office sources or Customer->Office
    // auto-mapping rules.
    CUSTOMER_FALLBACK_NUMBERS: [
        '8801853351920','8801972316145','8801842506248','8801318922066',
        '8801931988712','8801886341564','8801794472920','8801568130148',
        '8801774163620','8801852608729','8801845646693','8801906485558',
        '8801765874226','8801330923258','8801713940852','8801895428625',
        '8801939527842','8801300193267','8801887772911','8801979894495',
        '8801902420941'
    ],

    // ========================================================
    // BOT IDENTITY / NOTICE BROADCAST
    // ========================================================
    // The bot's own WhatsApp ID is never treated as a customer/source.
    BOT_SELF_ID: '15990649786380@lid',

    // Only these configured Office numbers may start /নোটিশ.
    NOTICE_AUTHORIZED_SENDERS: [
        '8801904325245',
        '8801720543351',
        '8801989382710',
        '8801747697869',
        '8801319145271',
        '18042018042',
        '8801852608729',
        '8801713940852',
        '8801939527842'
    ],
    // Runtime WhatsApp IDs for Offices whose phone number is exposed as @lid. These IDs are also authorized for /নোটিশ.
    NOTICE_AUTHORIZED_SENDER_IDS: [
        '26114021924982@lid'
    ],

    // /নোটিশ broadcasts to the configured customer recipients.
    NOTICE_RECIPIENTS: [
        '8801895428625',
        '8801906485558',
        '8801318922066',
        '8801845646693',
        '8801887772911',
        '8801939527842',
        '8801794472920',
        '8801852608729',
        '966500634986',
        '8801989382710',
        '8801979894495',
        '8801931988712',
        '8801853351920',
        '8801626418876',
        '8801743491285',
        '8801742434669',
        '8801330923258'
    ],

    // ========================================================
    // OFFICE TARGETS
    // ========================================================

    OFFICES: {

        ZON_09: {
            id: 'ZON_09',
            name: 'অঞ্চল-০৯ / Zon-09',
            number: '8801904325245',
            keywords: [
                'zon-09','zon 09','zone-09','zone 09','zon09','zone09',
                'zon-9','zon 9','zon9','zone-9','zone 9','zone9',
                'জোন-০৯','জোন ০৯','জোন০৯','জোন-৯','জোন ৯','জোন৯',
                'জন-০৯','জন ০৯','জন৯','জুন-০৯','জুন ০৯','জুন৯',
                'অঞ্চল-০৯','অঞ্চল -০৯','অঞ্চল ০৯','অঞ্চল-09','অঞ্চল 09',
                'অঞ্চল-৯','অঞ্চল ৯',
                'সরকার বাড়ী','সরকার বাড়ী','সরকারবাড়ী','সরকারবাড়ী'
            ]
        },

        ZON_08: {
            id: 'ZON_08',
            name: 'অঞ্চল-০৮ / Zon-08',
            number: '8801720543351',
            keywords: [
                'zon-08','zon 08','zone-08','zone 08','zon08','zone08',
                'zon-8','zon 8','zon8','zone-8','zone 8','zone8',
                'জোন-০৮','জোন ০৮','জোন০৮','জোন-৮','জোন ৮','জোন৮',
                'জন-০৮','জন ০৮','জন৮','জুন-০৮','জুন ০৮','জুন৮',
                'অঞ্চল-০৮','অঞ্চল -০৮','অঞ্চল ০৮','অঞ্চল-08','অঞ্চল 08',
                'অঞ্চল-৮','অঞ্চল ৮'
            ]
        },

        ZON_07: {
            id: 'ZON_07',
            name: 'অঞ্চল-০৭ / Zon-07 / Mymensingh City Zon-02',
            number: '8801989382710',
            whatsappIds: ['120363431933150409@g.us'],
            keywords: [
                'zon-07','zon 07','zone-07','zone 07','zon07','zone07',
                'zon-7','zon 7','zon7','zone-7','zone 7','zone7',
                'জোন-০৭','জোন ০৭','জোন০৭','জোন-৭','জোন ৭','জোন৭',
                'জন-০৭','জন ০৭','জন৭','জুন-০৭','জুন ০৭','জুন৭',
                'অঞ্চল-০৭','অঞ্চল -০৭','অঞ্চল ০৭','অঞ্চল-07','অঞ্চল 07',
                'অঞ্চল-৭','অঞ্চল ৭',
                'mymensingh city zon-02',
                'mymensingh city zone-02',
                'mymensingh city zon 02',
                'mymensingh city zone 02',
                'mymensingh city zon-2',
                'mymensingh city zone-2',
                'ময়মনসিংহ সিটি অঞ্চল-০২',
                'ময়মনসিংহ সিটি অঞ্চল-২',
                'ময়মনসিংহ সিটি জোন-০২',
                'ময়মনসিংহ সিটি জোন-২',
                'ময়মনসিংহ'
            ]
        },

        ZON_03: {
            id: 'ZON_03',
            name: 'অঞ্চল-০৩ / Zon-03 Azimpur',
            number: '8801989382710',
            // WhatsApp may expose this Office as a LID instead of its phone number.
            whatsappIds: ['26114021924982@lid'],
            keywords: [
                'zon-03','zon 03','zone-03','zone 03','zon03','zone03',
                'zon-3','zon 3','zon3','zone-3','zone 3','zone3',
                'জোন-০৩','জোন ০৩','জোন০৩','জোন-৩','জোন ৩','জোন৩',
                'জন-০৩','জন ০৩','জন৩','জুন-০৩','জুন ০৩','জুন৩',
                'অঞ্চল-০৩','অঞ্চল -০৩','অঞ্চল ০৩','অঞ্চল-03','অঞ্চল 03',
                'অঞ্চল-৩','অঞ্চল ৩',
                'zon-03 azimpur','azimpur','আজিমপুর'
            ]
        },

        ZON_10_SOUTH: {
            id: 'ZON_10_SOUTH',
            name: 'অঞ্চল-১০ ঢাকা দক্ষিণ সিটি কর্পোরেশন / Zon-10',
            number: '8801852608729',
            keywords: [
                'অঞ্চল-১০ ঢাকা দক্ষিণ সিটি কর্পোরেশন',
                'অঞ্চল ১০ ঢাকা দক্ষিণ সিটি কর্পোরেশন',
                'অঞ্চল-১০ দক্ষিণ সিটি',
                'অঞ্চল ১০ দক্ষিণ সিটি',
                'ঢাকা দক্ষিণ সিটি কর্পোরেশন',
                'ঢাকা দক্ষিণ সিটি',
                'দক্ষিণ সিটি কর্পোরেশন',
                'দক্ষিণ সিটি',
                'dhaka south city corporation',
                'dhaka south city',
                'south city corporation',
                'south city zon-10',
                'south city zone-10',
                'zon-10 south',
                'zone-10 south'
            ]
        },

        ZON_06: {
            id: 'ZON_06',
            name: 'অঞ্চল-০৬ / Zon-06',
            number: '8801319145271',
            keywords: [
                'zon-06','zon 06','zone-06','zone 06','zon06','zone06',
                'zon-6','zon 6','zon6','zone-6','zone 6','zone6',
                'জোন-০৬','জোন ০৬','জোন০৬','জোন-৬','জোন ৬','জোন৬',
                'জন-০৬','জন ০৬','জন৬','জুন-০৬','জুন ০৬','জুন৬',
                'অঞ্চল-০৬','অঞ্চল -০৬','অঞ্চল ০৬','অঞ্চল-06','অঞ্চল 06',
                'অঞ্চল-৬','অঞ্চল ৬'
            ]
        }
    },

    // উত্তর = Zon-10
    NORTH_OFFICE: {
        id: 'NORTH',
        name: 'উত্তর / Zon-10',
        number: '8801989382710',
        keywords: [
            'উত্তর',
            'উত্তরের',
            'উত্তর অফিস',
            'উত্তর সিটি',
            'north',
            'zon-10','zon 10','zone-10','zone 10','zon10','zone10',
            'zon-10','zon 10',
            'জোন-১০','জোন ১০','জোন১০','জোন-10','জোন 10',
            'জন-১০','জন ১০','জন১০','জুন-১০','জুন ১০','জুন১০',
            'অঞ্চল-১০','অঞ্চল ১০'
        ]
    },

    // ========================================================
    // SPECIAL SERVICES
    // ========================================================

    RATE_PERSON: {
        number: '18042018042',
        keywords: [
            'sign','sain','sine','signe','signature','sig',
            'nid','n i d',
            'সাইন','সই','সিগনেচার','নিড','এনআইডি','এন আই ডি'
        ]
    },

    USER_PASS: {
        number: '8801852608729',
        fixedCustomerRate: 70,
        keywords: [
            'user pass','user pas','userpass',
            'ইউজার পাস','ইউজার পাশ','ইউজারপাস',
            'পাস হবে','pas hobe','pass hobe'
        ]
    },

    TAKAMOL: {
        number: '8801713940852',
        customerExtra: 2000,
        keywords: [
            'takamol','takammul','takamul',
            'তাকামমুল','তাকামুল','তাকামোল',
            'takamol certificate',
            'তাকামমুল সার্টিফিকেট',
            'তাকামুল সার্টিফিকেট'
        ]
    },

    CANCEL_KEYWORDS: [
        'cancel','cancle','cancell',
        'ক্যানসেল','ক্যান্সেল','কেনসেল','বাতিল'
    ],

    PENDING_MINUTES: 180,

    // ========================================================
    // WALLET SYSTEM
    // ========================================================
    // Each WhatsApp sender gets an independent wallet account. Add the
    // administrator number(s) here before using /wallet add.
    WALLET_ENABLED: true,
    WALLET_DB_FILE: 'wallet.json',
    WALLET_ADMIN_NUMBERS: [],
    // Set the charge per successful /make. 0 keeps the wallet as an
    // identity/balance system without charging until you choose a price.
    MAKE_WALLET_COST: 4,
    V153_APPLICATION_WALLET_COST: 5,

    // ========================================================
    // OPTIONAL ORDER SYSTEM
    // ========================================================
    ORDER_SYSTEM_ENABLED: false,
    // Put the admin WhatsApp number(s) here in international format, without +.
    // Example: ['8801XXXXXXXXX']
    ORDER_ADMIN_NUMBERS: [],
    ORDER_DB_FILE: 'orders.json',
    ORDER_DESTINATIONS: {
        SAIN: '18042018042',
        BIOMETRIC: '8801852608729',
        USER_PASS: '8801852608729',
        BIKASH_INFO: '',
        SMART_CARD: '',
        SERVER_COPY: '',
        BENEFIT_DOWNLOAD: ''
    },

    // ========================================================
    // SIX-DIGIT CODE MONITOR
    // ========================================================
    SIX_DIGIT_CODE_MONITOR_ENABLED: true,
    SIX_DIGIT_CODE_MONITOR_IDS: [
        '8801331167629@c.us',
        '15990649786380@lid',
        '247184477950079@lid'
    ],
    // Daily report is sent to these recipients at 01:00 Asia/Dhaka.
    // Configure the destination explicitly for your own account/admin.
    SIX_DIGIT_CODE_REPORT_RECIPIENTS: ['8801331167629@c.us'],
    SIX_DIGIT_CODE_DB_FILE: 'six_digit_code_counts.json',


    // Optional legacy config. Empty means no extra fixed group rule.
    GENERAL_GROUP_NAMES: [],
    FIXED_GROUPS: [],

    // ========================================================
    // AUTO OFFICE ROUTING SOURCES
    // ========================================================
    // For these exact WhatsApp source IDs, a valid Application Number +
    // customer name + birth date is enough to accept the application.
    // The bot will NOT ask the customer for an office name. If the message
    // itself contains an office/zone, that existing mapping wins. Otherwise
    // the configured defaultOfficeId is used.
    //
    // Replace/add IDs here as needed. Group IDs end with @g.us and personal
    // WhatsApp/LID sources can end with @c.us or @lid.
    CUSTOMER_TEXT_IGNORE_WHEN_APPLICATION_ACTIVE: true,
    OFFICE_DOB_MATCH_DELIVERY_ENABLED: true,
    OFFICE_DOB_ONLY_MATCH: true,
    OFFICE_NAME_OPTIONAL: true,
    CUSTOMER_PREAPP_DOCUMENT_HOLD_ENABLED: true,
    CUSTOMER_PREAPP_DOCUMENT_REATTACH_ENABLED: true,

    AUTO_OFFICE_ROUTING_SOURCES: [
        // ZON auto-mapping is based ONLY on the Group ID.
        // The member/sender @lid is a Personal ID and is intentionally NOT
        // registered here, so Personal and Group flows cannot be merged.
        { sourceId: '120363418189243977@g.us', defaultOfficeId: 'ZON_09' },
        { sourceId: '120363408713882688@g.us', defaultOfficeId: 'ZON_09' },
        { sourceId: '8801939527842@lid', defaultOfficeId: 'ZON_09' },
        { sourceId: '8801939527842@c.us', defaultOfficeId: 'ZON_09' }
    ]
};

// Runtime configuration overrides are managed by the Web Admin Panel.
// They are intentionally kept outside this source file so operational changes
// do not require editing JavaScript.
try {
    const runtimeConfig = require('./runtime_config');
    runtimeConfig.deepMerge(module.exports, runtimeConfig.load());
} catch (e) {
    console.log('⚠️ Runtime config load skipped:', e.message);
}
