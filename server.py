import sys
import os
import uuid
from datetime import datetime, date
from typing import List, Optional

import uvicorn
from fastapi import FastAPI, Depends, HTTPException, Request, WebSocket, WebSocketDisconnect, BackgroundTasks
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlmodel import Field, Session, SQLModel, create_engine, select, func
from contextlib import asynccontextmanager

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

sqlite_url = f"sqlite:///{DB_PATH}"
engine = create_engine(sqlite_url, connect_args={"check_same_thread": False})

class Order(SQLModel, table=True):
    __tablename__ = "orders"
    __table_args__ = {'extend_existing': True}
    id: str = Field(default_factory=lambda: str(uuid.uuid4()), primary_key=True)
    date_str: str = Field(index=True)
    queueNumber: int = Field(default=0)
    stickCount: int = Field(default=0)
    type: str = Field(default="grill")
    spiceLevel: Optional[str] = Field(default=None)
    dineOption: Optional[str] = Field(default=None)
    sauceCount: int = Field(default=0)
    totalPrice: int = Field(default=0)
    paymentMethod: Optional[str] = Field(default=None)
    isPaid: bool = Field(default=False)
    isPickedUp: bool = Field(default=False)
    createdAt: str = Field(default_factory=lambda: datetime.now().isoformat())
    updatedAt: str = Field(default_factory=lambda: datetime.now().isoformat())

def create_db_and_tables():
    SQLModel.metadata.create_all(engine)

def get_session():
    with Session(engine) as session:
        yield session

def get_today_date():
    return date.today().isoformat()

@asynccontextmanager
async def lifespan(app: FastAPI):
    create_db_and_tables()
    yield

app = FastAPI(title="Mala Queue Server", lifespan=lifespan)

class ConnectionManager:
    def __init__(self):
        self.active_connections: list[WebSocket] = []

    async def connect(self, websocket: WebSocket):
        await websocket.accept()
        self.active_connections.append(websocket)

    def disconnect(self, websocket: WebSocket):
        self.active_connections.remove(websocket)

    async def broadcast(self, message: str):
        for connection in list(self.active_connections):
            try:
                await connection.send_text(message)
            except Exception:
                pass

manager = ConnectionManager()

@app.websocket("/ws/orders")
async def websocket_endpoint(websocket: WebSocket):
    await manager.connect(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        manager.disconnect(websocket)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

class OrderCreate(BaseModel):
    id: Optional[str] = None
    date: Optional[str] = None
    queueNumber: Optional[int] = None
    stickCount: Optional[int] = 0
    type: Optional[str] = "grill"
    spiceLevel: Optional[str] = None
    dineOption: Optional[str] = None
    sauceCount: Optional[int] = 0
    paymentMethod: Optional[str] = None
    isPaid: Optional[bool] = True
    isPickedUp: Optional[bool] = False
    createdAt: Optional[str] = None
    updatedAt: Optional[str] = None

class OrderUpdate(BaseModel):
    stickCount: Optional[int] = None
    type: Optional[str] = None
    spiceLevel: Optional[str] = None
    dineOption: Optional[str] = None
    sauceCount: Optional[int] = None
    paymentMethod: Optional[str] = None
    isPaid: Optional[bool] = None
    isPickedUp: Optional[bool] = None
    updatedAt: Optional[str] = None

@app.get("/api/orders")
def read_orders(date: str = None, session: Session = Depends(get_session)):
    target_date = date or get_today_date()
    statement = select(Order).where(Order.date_str == target_date).order_by(Order.queueNumber)
    orders = session.exec(statement).all()
    
    next_q = 1
    if orders:
        next_q = max([o.queueNumber for o in orders]) + 1
        
    return {"orders": orders, "nextQueueNumber": next_q}

@app.get("/api/today")
def read_today_orders(session: Session = Depends(get_session)):
    today = get_today_date()
    statement = select(Order).where(Order.date_str == today).order_by(Order.queueNumber)
    orders = session.exec(statement).all()
    
    next_q = 1
    if orders:
        next_q = max([o.queueNumber for o in orders]) + 1
        
    return {
        "date": today,
        "orders": orders,
        "nextQueueNumber": next_q
    }

@app.post("/api/orders", status_code=201)
def create_order(order_data: OrderCreate, background_tasks: BackgroundTasks, session: Session = Depends(get_session)):
    date_str = order_data.date or get_today_date()
    
    if order_data.queueNumber is not None:
        next_q = order_data.queueNumber
    else:
        statement = select(func.max(Order.queueNumber)).where(Order.date_str == date_str)
        max_q = session.exec(statement).first()
        next_q = (max_q or 0) + 1

    total_price = (order_data.stickCount or 0) * PRICE_PER_STICK + (order_data.sauceCount or 0) * PRICE_PER_SAUCE
    
    order = Order(
        id=order_data.id or str(uuid.uuid4()),
        date_str=date_str,
        queueNumber=next_q,
        stickCount=order_data.stickCount,
        type=order_data.type,
        spiceLevel=order_data.spiceLevel if order_data.type == 'grill' else None,
        dineOption=order_data.dineOption if order_data.type == 'shabu' else None,
        sauceCount=order_data.sauceCount,
        totalPrice=total_price,
        paymentMethod=order_data.paymentMethod if order_data.isPaid else None,
        isPaid=order_data.isPaid,
        isPickedUp=order_data.isPickedUp,
        createdAt=order_data.createdAt or datetime.now().isoformat(),
        updatedAt=order_data.updatedAt or datetime.now().isoformat()
    )
    
    session.add(order)
    session.commit()
    session.refresh(order)
    
    background_tasks.add_task(manager.broadcast, "refresh")
    
    return {"success": True, "order": order, "queueNumber": order.queueNumber}

@app.put("/api/orders/{order_id}")
def update_order(order_id: str, order_update: OrderUpdate, background_tasks: BackgroundTasks, session: Session = Depends(get_session)):
    order = session.get(Order, order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
        
    if order_update.stickCount is not None:
        order.stickCount = order_update.stickCount
    if order_update.type is not None:
        order.type = order_update.type
    if order_update.spiceLevel is not None:
        order.spiceLevel = order_update.spiceLevel
    if order_update.dineOption is not None:
        order.dineOption = order_update.dineOption
    if order_update.sauceCount is not None:
        order.sauceCount = order_update.sauceCount
    if order_update.paymentMethod is not None:
        order.paymentMethod = order_update.paymentMethod
    if order_update.isPaid is not None:
        order.isPaid = order_update.isPaid
    if order_update.isPickedUp is not None:
        order.isPickedUp = order_update.isPickedUp
    
    order.updatedAt = order_update.updatedAt or datetime.now().isoformat()
    order.totalPrice = order.stickCount * PRICE_PER_STICK + order.sauceCount * PRICE_PER_SAUCE
    
    session.add(order)
    session.commit()
    session.refresh(order)
    
    background_tasks.add_task(manager.broadcast, "refresh")
    
    return {"success": True, "order": order}

@app.delete("/api/orders/{order_id}")
def delete_order(order_id: str, background_tasks: BackgroundTasks, session: Session = Depends(get_session)):
    order = session.get(Order, order_id)
    if not order:
        raise HTTPException(status_code=404, detail="Order not found")
        
    session.delete(order)
    session.commit()
    background_tasks.add_task(manager.broadcast, "refresh")
    return {"success": True, "deleted": True}

@app.delete("/api/orders")
def clear_orders(background_tasks: BackgroundTasks, date: str = None, clear: str = 'false', session: Session = Depends(get_session)):
    if clear != 'true':
        raise HTTPException(status_code=400, detail="Must provide clear=true")
        
    target_date = date or get_today_date()
    statement = select(Order).where(Order.date_str == target_date)
    orders = session.exec(statement).all()
    
    for order in orders:
        session.delete(order)
    session.commit()
    
    background_tasks.add_task(manager.broadcast, "refresh")
    
    return {"success": True, "message": f"Cleared all orders for {target_date}"}

@app.get("/")
def serve_index():
    return FileResponse(os.path.join(BASE_DIR, "index.html"))

@app.get("/{filename}")
def serve_root_files(filename: str):
    allowed_files = ['index.html', 'display.html', 'app.js', 'display.js', 'style.css', 'favicon.ico']
    if filename in allowed_files:
        filepath = os.path.join(BASE_DIR, filename)
        if os.path.exists(filepath):
            return FileResponse(filepath)
    raise HTTPException(status_code=404, detail="Not found")

if __name__ == "__main__":
    print('🌶️ Starting Mala Queue Server (FastAPI + SQLModel)')
    uvicorn.run("server:app", host="0.0.0.0", port=8766, reload=True)
