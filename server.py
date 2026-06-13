"""
🌶️ Mala Queue Server - REST API Backend with SQLite
Serves static files + JSON API for order management
"""

import json
import os
import sqlite3
import sys
import uuid
from datetime import datetime, date
from http.server import HTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

if sys.stdout.encoding != 'utf-8':
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except AttributeError:
        pass

BASE_DIR = os.path.dirname(__file__)
DATA_DIR = os.path.join(BASE_DIR, 'data')
DB_PATH = os.path.join(BASE_DIR, 'mala_queue.db')

PRICE_PER_STICK = 10
PRICE_PER_SAUCE = 10


def get_today_date():
    return date.today().isoformat()


def get_db():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    conn = get_db()
    c = conn.cursor()
    c.execute('''
        CREATE TABLE IF NOT EXISTS orders (
            id TEXT PRIMARY KEY,
            date_str TEXT,
            queueNumber INTEGER,
            stickCount INTEGER,
            type TEXT,
            spiceLevel TEXT,
            dineOption TEXT,
            sauceCount INTEGER,
            totalPrice INTEGER,
            paymentMethod TEXT,
            isPaid INTEGER,
            isPickedUp INTEGER,
            createdAt TEXT,
            updatedAt TEXT
        )
    ''')
    conn.commit()
    conn.close()


def migrate_json_to_sqlite():
    if not os.path.exists(DATA_DIR):
        return

    conn = get_db()
    c = conn.cursor()

    for filename in os.listdir(DATA_DIR):
        if not filename.endswith('.json'):
            continue
        
        date_str = filename.replace('.json', '')
        filepath = os.path.join(DATA_DIR, filename)
        
        try:
            with open(filepath, 'r', encoding='utf-8') as f:
                data = json.load(f)
                orders = data.get('orders', [])
                
                for order in orders:
                    # Check if exists
                    c.execute("SELECT 1 FROM orders WHERE id = ?", (order['id'],))
                    if c.fetchone():
                        continue
                        
                    c.execute('''
                        INSERT INTO orders (
                            id, date_str, queueNumber, stickCount, type, spiceLevel,
                            dineOption, sauceCount, totalPrice, paymentMethod, isPaid,
                            isPickedUp, createdAt, updatedAt
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ''', (
                        order['id'],
                        date_str,
                        order.get('queueNumber', 0),
                        order.get('stickCount', 0),
                        order.get('type', 'grill'),
                        order.get('spiceLevel'),
                        order.get('dineOption'),
                        order.get('sauceCount', 0),
                        order.get('totalPrice', 0),
                        order.get('paymentMethod'),
                        1 if order.get('isPaid') else 0,
                        1 if order.get('isPickedUp') else 0,
                        order.get('createdAt', datetime.now().isoformat()),
                        order.get('updatedAt', datetime.now().isoformat())
                    ))
            conn.commit()
            
            # Rename migrated file to avoid re-migrating
            os.replace(filepath, filepath + '.migrated')
            print(f"[MIGRATION] Migrated {filename} to SQLite.")
        except Exception as e:
            print(f"[MIGRATION ERROR] Failed to migrate {filename}: {e}")

    conn.close()


def load_orders(date_str):
    conn = get_db()
    c = conn.cursor()
    c.execute("SELECT * FROM orders WHERE date_str = ? ORDER BY queueNumber ASC", (date_str,))
    rows = c.fetchall()
    
    orders = []
    max_q = 0
    for r in rows:
        order = dict(r)
        order['isPaid'] = bool(order['isPaid'])
        order['isPickedUp'] = bool(order['isPickedUp'])
        orders.append(order)
        if order['queueNumber'] > max_q:
            max_q = order['queueNumber']
            
    conn.close()
    return {'nextQueueNumber': max_q + 1, 'orders': orders}


def json_response(handler, data, status=200):
    handler.send_response(status)
    handler.send_header('Content-Type', 'application/json; charset=utf-8')
    handler.send_header('Access-Control-Allow-Origin', '*')
    handler.send_header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
    handler.send_header('Access-Control-Allow-Headers', 'Content-Type')
    handler.end_headers()
    handler.wfile.write(json.dumps(data, ensure_ascii=False).encode('utf-8'))


def parse_post_body(handler):
    length = int(handler.headers.get('Content-Length', 0))
    if length == 0:
        return {}
    raw = handler.rfile.read(length)
    return json.loads(raw.decode('utf-8'))


class MalaHandler(SimpleHTTPRequestHandler):

    def do_OPTIONS(self):
        self.send_response(200)
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.end_headers()

    def do_HEAD(self):
        parsed = urlparse(self.path)
        path = parsed.path
        if path == '/api/orders':
            self.send_response(200)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Access-Control-Allow-Origin', '*')
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type')
            self.end_headers()
            return
        super().do_HEAD()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == '/api/orders':
            params = parse_qs(parsed.query)
            date_str = params.get('date', [get_today_date()])[0]
            data = load_orders(date_str)
            return json_response(self, {'orders': data['orders'], 'nextQueueNumber': data['nextQueueNumber']})

        if path == '/api/today':
            today = get_today_date()
            data = load_orders(today)
            return json_response(self, {
                'date': today,
                'orders': data['orders'],
                'nextQueueNumber': data['nextQueueNumber'],
            })

        return super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == '/api/orders':
            body = parse_post_body(self)
            date_str = body.get('date', get_today_date())
            
            stick_count = int(body.get('stickCount', 0))
            sauce_count = int(body.get('sauceCount', 0))
            total_price = stick_count * PRICE_PER_STICK + sauce_count * PRICE_PER_SAUCE
            
            conn = get_db()
            c = conn.cursor()

            # Fetch next queue if client didn't provide one
            client_q = body.get('queueNumber')
            if client_q is not None:
                next_q = int(client_q)
            else:
                c.execute("SELECT MAX(queueNumber) as m FROM orders WHERE date_str = ?", (date_str,))
                row = c.fetchone()
                next_q = (row['m'] or 0) + 1


            order = {
                'id': body.get('id', str(uuid.uuid4())),
                'date_str': date_str,
                'queueNumber': next_q,
                'stickCount': stick_count,
                'type': body.get('type', 'grill'),
                'spiceLevel': body.get('spiceLevel'),
                'dineOption': body.get('dineOption'),
                'sauceCount': sauce_count,
                'totalPrice': total_price,
                'paymentMethod': body.get('paymentMethod', 'cash') if body.get('isPaid', True) else None,
                'isPaid': 1 if body.get('isPaid', True) else 0,
                'isPickedUp': 1 if body.get('isPickedUp', False) else 0,
                'createdAt': body.get('createdAt', datetime.now().isoformat()),
                'updatedAt': body.get('updatedAt', datetime.now().isoformat()),
            }

            if order['type'] == 'shabu':
                order['spiceLevel'] = None
            elif order['type'] == 'grill':
                order['dineOption'] = None

            c.execute('''
                INSERT INTO orders (
                    id, date_str, queueNumber, stickCount, type, spiceLevel,
                    dineOption, sauceCount, totalPrice, paymentMethod, isPaid,
                    isPickedUp, createdAt, updatedAt
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ''', (
                order['id'], order['date_str'], order['queueNumber'], order['stickCount'],
                order['type'], order['spiceLevel'], order['dineOption'], order['sauceCount'],
                order['totalPrice'], order['paymentMethod'], order['isPaid'],
                order['isPickedUp'], order['createdAt'], order['updatedAt']
            ))
            conn.commit()
            conn.close()
            
            # Format back for frontend
            order['isPaid'] = bool(order['isPaid'])
            order['isPickedUp'] = bool(order['isPickedUp'])

            return json_response(self, {'success': True, 'order': order, 'queueNumber': order['queueNumber']}, 201)

        return json_response(self, {'error': 'Not found'}, 404)

    def do_PUT(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path.startswith('/api/orders/'):
            order_id = path.split('/')[-1]
            body = parse_post_body(self)
            
            conn = get_db()
            c = conn.cursor()
            c.execute("SELECT * FROM orders WHERE id = ?", (order_id,))
            row = c.fetchone()
            
            if not row:
                conn.close()
                return json_response(self, {'error': 'Order not found'}, 404)
                
            order = dict(row)
            
            if 'stickCount' in body:
                order['stickCount'] = int(body['stickCount'])
            if 'type' in body:
                order['type'] = body['type']
            if 'spiceLevel' in body:
                order['spiceLevel'] = body['spiceLevel']
            if 'dineOption' in body:
                order['dineOption'] = body['dineOption']
            if 'sauceCount' in body:
                order['sauceCount'] = int(body['sauceCount'])
            if 'isPaid' in body:
                order['isPaid'] = 1 if body['isPaid'] else 0
            if 'paymentMethod' in body:
                order['paymentMethod'] = body['paymentMethod']
            if 'isPickedUp' in body:
                order['isPickedUp'] = 1 if body['isPickedUp'] else 0
            if 'updatedAt' in body:
                order['updatedAt'] = body['updatedAt']
            else:
                order['updatedAt'] = datetime.now().isoformat()

            order['totalPrice'] = order['stickCount'] * PRICE_PER_STICK + (order.get('sauceCount', 0) * PRICE_PER_SAUCE)

            c.execute('''
                UPDATE orders SET
                    stickCount = ?, type = ?, spiceLevel = ?, dineOption = ?,
                    sauceCount = ?, totalPrice = ?, paymentMethod = ?, isPaid = ?,
                    isPickedUp = ?, updatedAt = ?
                WHERE id = ?
            ''', (
                order['stickCount'], order['type'], order['spiceLevel'], order['dineOption'],
                order['sauceCount'], order['totalPrice'], order['paymentMethod'], order['isPaid'],
                order['isPickedUp'], order['updatedAt'], order['id']
            ))
            conn.commit()
            conn.close()
            
            order['isPaid'] = bool(order['isPaid'])
            order['isPickedUp'] = bool(order['isPickedUp'])

            return json_response(self, {'success': True, 'order': order})

        return json_response(self, {'error': 'Not found'}, 404)

    def do_DELETE(self):
        parsed = urlparse(self.path)
        path = parsed.path
        params = parse_qs(parsed.query)

        if path == '/api/orders' and params.get('clear', ['false'])[0] == 'true':
            date_str = params.get('date', [get_today_date()])[0]
            conn = get_db()
            c = conn.cursor()
            c.execute("DELETE FROM orders WHERE date_str = ?", (date_str,))
            conn.commit()
            conn.close()
            return json_response(self, {'success': True, 'message': f'Cleared all orders for {date_str}'})

        if path.startswith('/api/orders/'):
            order_id = path.split('/')[-1]
            conn = get_db()
            c = conn.cursor()
            c.execute("DELETE FROM orders WHERE id = ?", (order_id,))
            deleted = c.rowcount > 0
            conn.commit()
            conn.close()

            if deleted:
                return json_response(self, {'success': True, 'deleted': True})
            return json_response(self, {'error': 'Order not found'}, 404)

        return json_response(self, {'error': 'Not found'}, 404)

    def log_message(self, format, *args):
        msg = format % args
        if '/api/' in msg:
            print(f'[API] {msg}')
        else:
            super().log_message(format, *args)


if __name__ == '__main__':
    print('🔧 Initializing SQLite Database...')
    init_db()
    migrate_json_to_sqlite()
    
    port = 8766
    server = HTTPServer(('0.0.0.0', port), MalaHandler)
    print(f'🌶️ Mala Queue Server running on http://localhost:{port}')
    print(f'🗄️ Database: {DB_PATH}')
    print(f'📋 API: http://localhost:{port}/api/today')
    print('Press Ctrl+C to stop')
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\n👋 Server stopped')
        server.server_close()
