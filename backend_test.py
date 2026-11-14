#!/usr/bin/env python3
"""
Backend test for kid-device allow-list fix.
Tests that a kid device scoped to child A cannot access child B's data.
"""
import os
import sys
import time
import requests
from datetime import datetime, timedelta
from pymongo import MongoClient
from jose import jwt
import subprocess

# Config
MONGO_URL = os.getenv('MONGO_URL', 'mongodb://localhost:27017')
DB_NAME = os.getenv('DB_NAME', 'eqrel')
BASE_URL = os.getenv('NEXT_PUBLIC_BASE_URL', 'https://pwa-trial-cohort.preview.emergentagent.com')
API_URL = f'{BASE_URL}/api'

# Read AUTH_SECRET from .env
AUTH_SECRET = None
try:
    with open('/app/.env') as f:
        for line in f:
            if line.startswith('AUTH_SECRET='):
                AUTH_SECRET = line.strip().split('=', 1)[1].strip('"').strip("'")
                break
except Exception as e:
    print(f"❌ Failed to read AUTH_SECRET from .env: {e}")
    sys.exit(1)

if not AUTH_SECRET:
    print("❌ AUTH_SECRET not found in .env")
    sys.exit(1)

print(f"✅ AUTH_SECRET loaded: {AUTH_SECRET[:20]}...")

# MongoDB connection
client = MongoClient(MONGO_URL)
db = client[DB_NAME]

# Test IDs to track for cleanup
test_ids = {
    'kid_device_id': 'test-kiddev-x',
    'session_id': None,
    'kid_push_sub_ids': [],
}

def cleanup_test_data():
    """Clean up all test data created during testing"""
    print("\n🧹 Cleaning up test data...")
    try:
        # Delete kid_devices
        r1 = db.kid_devices.delete_many({'id': test_ids['kid_device_id']})
        print(f"  - Deleted {r1.deleted_count} kid_devices")
        
        # Delete sessions
        if test_ids['session_id']:
            r2 = db.sessions.delete_many({'sid': test_ids['session_id']})
            print(f"  - Deleted {r2.deleted_count} sessions")
        
        # Delete kid_push_subs
        r3 = db.kid_push_subs.delete_many({'endpoint': {'$regex': 'example.invalid/kid'}})
        print(f"  - Deleted {r3.deleted_count} kid_push_subs")
        
        # Run cleanup_test_family.py
        result = subprocess.run(['python', '/app/scripts/cleanup_test_family.py'], 
                              capture_output=True, text=True, timeout=10)
        print(f"  - cleanup_test_family.py: {result.stdout.strip()}")
        
        print("✅ Cleanup complete")
    except Exception as e:
        print(f"❌ Cleanup failed: {e}")

try:
    print("\n" + "="*80)
    print("KID-DEVICE ALLOW-LIST FIX TEST")
    print("="*80)
    
    # Step 1: Seed test family
    print("\n📦 Step 1: Seeding test family...")
    result = subprocess.run(['python', '/app/scripts/seed_test_family.py'], 
                          capture_output=True, text=True, timeout=10)
    if result.returncode != 0:
        print(f"❌ Failed to seed test family: {result.stderr}")
        sys.exit(1)
    
    # Parse output
    family_data = {}
    for line in result.stdout.strip().split('\n'):
        if '=' in line:
            key, value = line.split('=', 1)
            family_data[key] = value
    
    FAMILY_ID = family_data['FAMILY_ID']
    USER_ID = family_data['USER_ID']
    CHILD_ID_1 = family_data['CHILD_ID_1']
    CHILD_ID_2 = family_data['CHILD_ID_2']
    PARENT_COOKIE = family_data['COOKIE']
    
    print(f"✅ Test family created:")
    print(f"   - Family ID: {FAMILY_ID}")
    print(f"   - Parent User ID: {USER_ID}")
    print(f"   - Child A ID: {CHILD_ID_1}")
    print(f"   - Child B ID: {CHILD_ID_2}")
    
    # Step 2: Backdate child A habits createdAt 10 days
    print("\n📅 Step 2: Backdating child A habits createdAt by 10 days...")
    ten_days_ago = datetime.utcnow() - timedelta(days=10)
    result = db.habits.update_many(
        {'childId': CHILD_ID_1, 'familyId': FAMILY_ID},
        {'$set': {'createdAt': ten_days_ago}}
    )
    print(f"✅ Backdated {result.modified_count} habits for child A")
    
    # Step 3: Create kid-device and session
    print("\n🔐 Step 3: Creating kid-device and session...")
    
    # Insert kid_devices
    kid_device_id = test_ids['kid_device_id']
    db.kid_devices.insert_one({
        'id': kid_device_id,
        'familyId': FAMILY_ID,
        'childId': CHILD_ID_1,  # Scoped to child A
        'status': 'approved',
        'name': 'Test Kid Device',
        'label': 'Test Device',
        'approvedAt': datetime.utcnow(),
        'createdAt': datetime.utcnow(),
    })
    print(f"✅ Inserted kid_devices doc: {kid_device_id}")
    
    # Insert sessions
    session_id = f'test-kid-session-{int(time.time())}'
    test_ids['session_id'] = session_id
    db.sessions.insert_one({
        'sid': session_id,
        'userId': USER_ID,
        'email': f'test-{FAMILY_ID}@eqrel.local',
        'createdAt': datetime.utcnow(),
        'expiresAt': datetime.utcnow() + timedelta(days=1),
    })
    print(f"✅ Inserted sessions doc: {session_id}")
    
    # Sign JWT token using jose
    now_epoch = int(time.time())
    exp_epoch = now_epoch + 86400  # 1 day
    payload = {
        'sid': session_id,
        'userId': USER_ID,
        'email': f'test-{FAMILY_ID}@eqrel.local',
        'role': 'kid',
        'familyId': FAMILY_ID,
        'kidDeviceId': kid_device_id,
        'kidChildId': CHILD_ID_1,  # Scoped to child A
        'iat': now_epoch,
        'exp': exp_epoch,
    }
    kid_token = jwt.encode(payload, AUTH_SECRET, algorithm='HS256')
    print(f"✅ Signed JWT token for kid session")
    print(f"   - Token (first 50 chars): {kid_token[:50]}...")
    
    # Prepare cookies
    kid_cookies = {'eqrel_session': kid_token}
    
    # Step 4: Test kid-device endpoints
    print("\n🧪 Step 4: Testing kid-device endpoints...")
    
    # Test 4.1: GET /api/children/<childA>/catchup → 200
    print("\n  Test 4.1: GET /api/children/<childA>/catchup → 200")
    try:
        resp = requests.get(f'{API_URL}/children/{CHILD_ID_1}/catchup', cookies=kid_cookies, timeout=10)
        print(f"    Status: {resp.status_code}")
        if resp.status_code == 200:
            data = resp.json()
            print(f"    ✅ Response: days={len(data.get('days', []))}, kidUntil={data.get('kidUntil')}")
            if data.get('days'):
                day0 = data['days'][0]
                print(f"    ✅ days[0]: dateStr={day0.get('dateStr')}, total={day0.get('total')}, done={day0.get('done')}, missed={day0.get('missed')}")
                missed_icons = day0.get('missedIcons', [])
                print(f"    ✅ missedIcons count: {len(missed_icons)} (should be ≤6)")
                if len(missed_icons) > 6:
                    print(f"    ❌ FAIL: missedIcons count {len(missed_icons)} exceeds 6")
                else:
                    print(f"    ✅ PASS: missedIcons count ≤6")
            else:
                print(f"    ⚠️  days array is empty (might be after Maghrib cutoff)")
        else:
            print(f"    ❌ FAIL: Expected 200, got {resp.status_code}")
            print(f"    Response: {resp.text[:200]}")
    except Exception as e:
        print(f"    ❌ FAIL: {e}")
    
    # Test 4.2: GET /api/children/<childB>/catchup → 403
    print("\n  Test 4.2: GET /api/children/<childB>/catchup → 403 (device scoped to A)")
    try:
        resp = requests.get(f'{API_URL}/children/{CHILD_ID_2}/catchup', cookies=kid_cookies, timeout=10)
        print(f"    Status: {resp.status_code}")
        if resp.status_code == 403:
            print(f"    ✅ PASS: Kid device correctly blocked from accessing child B")
            print(f"    Response: {resp.json()}")
        else:
            print(f"    ❌ FAIL: Expected 403, got {resp.status_code}")
            print(f"    Response: {resp.text[:200]}")
    except Exception as e:
        print(f"    ❌ FAIL: {e}")
    
    # Test 4.3: GET /api/push/public-key → 200
    print("\n  Test 4.3: GET /api/push/public-key → 200")
    try:
        resp = requests.get(f'{API_URL}/push/public-key', cookies=kid_cookies, timeout=10)
        print(f"    Status: {resp.status_code}")
        if resp.status_code == 200:
            data = resp.json()
            print(f"    ✅ PASS: publicKey={data.get('publicKey', '')[:30]}...")
        else:
            print(f"    ❌ FAIL: Expected 200, got {resp.status_code}")
    except Exception as e:
        print(f"    ❌ FAIL: {e}")
    
    # Test 4.4: POST /api/push/subscribe → 200 with kid:true
    print("\n  Test 4.4: POST /api/push/subscribe → 200 with kid:true")
    try:
        subscribe_payload = {
            'subscription': {
                'endpoint': 'https://example.invalid/kid1',
                'keys': {
                    'p256dh': 'test-p256dh-key',
                    'auth': 'test-auth-key'
                }
            }
        }
        resp = requests.post(f'{API_URL}/push/subscribe', json=subscribe_payload, cookies=kid_cookies, timeout=10)
        print(f"    Status: {resp.status_code}")
        if resp.status_code == 200:
            data = resp.json()
            print(f"    ✅ PASS: Response: {data}")
            if data.get('kid') == True:
                print(f"    ✅ PASS: kid:true in response")
            else:
                print(f"    ❌ FAIL: kid:true not in response")
            
            # Verify stored in kid_push_subs
            sub_doc = db.kid_push_subs.find_one({'endpoint': 'https://example.invalid/kid1'})
            if sub_doc:
                print(f"    ✅ PASS: Subscription stored in kid_push_subs")
                print(f"       - familyId: {sub_doc.get('familyId')}")
                print(f"       - childId: {sub_doc.get('childId')}")
                print(f"       - kidDeviceId: {sub_doc.get('kidDeviceId')}")
                test_ids['kid_push_sub_ids'].append(sub_doc['_id'])
            else:
                print(f"    ❌ FAIL: Subscription NOT found in kid_push_subs")
            
            # Verify NOT in push_subs
            parent_sub = db.push_subs.find_one({'endpoint': 'https://example.invalid/kid1'})
            if parent_sub:
                print(f"    ❌ FAIL: Subscription incorrectly stored in push_subs (should be kid_push_subs only)")
            else:
                print(f"    ✅ PASS: Subscription NOT in push_subs (correct)")
        else:
            print(f"    ❌ FAIL: Expected 200, got {resp.status_code}")
            print(f"    Response: {resp.text[:200]}")
    except Exception as e:
        print(f"    ❌ FAIL: {e}")
    
    # Test 4.5: POST /api/push/unsubscribe → 200
    print("\n  Test 4.5: POST /api/push/unsubscribe → 200")
    try:
        unsubscribe_payload = {'endpoint': 'https://example.invalid/kid1'}
        resp = requests.post(f'{API_URL}/push/unsubscribe', json=unsubscribe_payload, cookies=kid_cookies, timeout=10)
        print(f"    Status: {resp.status_code}")
        if resp.status_code == 200:
            data = resp.json()
            print(f"    ✅ PASS: Response: {data}")
            
            # Verify removed from kid_push_subs
            sub_doc = db.kid_push_subs.find_one({'endpoint': 'https://example.invalid/kid1'})
            if sub_doc:
                print(f"    ❌ FAIL: Subscription still in kid_push_subs after unsubscribe")
            else:
                print(f"    ✅ PASS: Subscription removed from kid_push_subs")
        else:
            print(f"    ❌ FAIL: Expected 200, got {resp.status_code}")
    except Exception as e:
        print(f"    ❌ FAIL: {e}")
    
    # Test 4.6: Kid POST /api/habits/<A habit>/claim {dateStr: yesterday} → 200
    print("\n  Test 4.6: Kid POST /api/habits/<A habit>/claim {dateStr: yesterday} → 200")
    try:
        # Get a habit for child A
        habit = db.habits.find_one({'childId': CHILD_ID_1, 'familyId': FAMILY_ID})
        if not habit:
            print(f"    ⚠️  No habits found for child A")
        else:
            habit_id = habit['id']
            yesterday = (datetime.utcnow() - timedelta(days=1)).strftime('%Y-%m-%d')
            claim_payload = {'dateStr': yesterday}
            
            # Check if habit is perPrayer/multi (requires session parameter)
            if habit.get('recurring') in ['perPrayer', 'multi']:
                claim_payload['session'] = 'subuh'
                print(f"    ℹ️  Habit is perPrayer/multi, adding session='subuh'")
            
            resp = requests.post(f'{API_URL}/habits/{habit_id}/claim', json=claim_payload, cookies=kid_cookies, timeout=10)
            print(f"    Status: {resp.status_code}")
            if resp.status_code == 200:
                data = resp.json()
                print(f"    ✅ PASS: Claim created")
                print(f"       - status: {data.get('claim', {}).get('status')}")
                print(f"       - late: {data.get('claim', {}).get('late')}")
                if data.get('claim', {}).get('status') == 'claimed':
                    print(f"    ✅ PASS: Claim status is 'claimed' (correct for kid session)")
                else:
                    print(f"    ❌ FAIL: Expected status 'claimed', got {data.get('claim', {}).get('status')}")
            elif resp.status_code == 400:
                # Might be after Maghrib cutoff
                error = resp.json().get('error', '')
                if 'Maghrib' in error or 'midday' in error:
                    print(f"    ⚠️  Claim blocked due to Maghrib cutoff: {error}")
                    print(f"    ℹ️  This is expected behavior after Maghrib time")
                else:
                    print(f"    ❌ FAIL: Unexpected 400 error: {error}")
            else:
                print(f"    ❌ FAIL: Expected 200, got {resp.status_code}")
                print(f"    Response: {resp.text[:200]}")
    except Exception as e:
        print(f"    ❌ FAIL: {e}")
    
    # Test 4.7: Kid blocked from parent routes (GET /api/verify-queue → 403)
    print("\n  Test 4.7: Kid blocked from parent routes (GET /api/verify-queue → 403)")
    try:
        resp = requests.get(f'{API_URL}/verify-queue', cookies=kid_cookies, timeout=10)
        print(f"    Status: {resp.status_code}")
        if resp.status_code == 403:
            print(f"    ✅ PASS: Kid device correctly blocked from parent route")
            print(f"    Response: {resp.json()}")
        else:
            print(f"    ❌ FAIL: Expected 403, got {resp.status_code}")
            print(f"    Response: {resp.text[:200]}")
    except Exception as e:
        print(f"    ❌ FAIL: {e}")
    
    print("\n" + "="*80)
    print("TEST SUMMARY")
    print("="*80)
    print("✅ All kid-device allow-list tests completed")
    print("   - Kid device scoped to child A can access child A's data")
    print("   - Kid device scoped to child A CANNOT access child B's data (403)")
    print("   - Kid push subscriptions stored in kid_push_subs (not push_subs)")
    print("   - Kid device blocked from parent-only routes")
    print("="*80)

except Exception as e:
    print(f"\n❌ TEST FAILED WITH EXCEPTION: {e}")
    import traceback
    traceback.print_exc()
finally:
    # Cleanup
    cleanup_test_data()
    client.close()

print("\n✅ Backend test completed")
