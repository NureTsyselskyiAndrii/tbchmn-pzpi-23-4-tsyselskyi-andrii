import copy
import time

import numpy as np
import torch
from sklearn.metrics import average_precision_score, log_loss


THREADS = 3


class Net(torch.nn.Module):
    def __init__(self, channels: int, hidden: int):
        super().__init__()
        self.gru = torch.nn.GRU(channels, hidden, batch_first=True)
        self.out = torch.nn.Linear(hidden, 1)

    def forward(self, x):
        return self.out(self.gru(x)[0][:, -1]).squeeze(1)


def predict(net, x, batch=8192) -> np.ndarray:
    net.eval()
    with torch.no_grad():
        return np.concatenate([torch.sigmoid(net(torch.from_numpy(x[i:i + batch]))).double().numpy() for i in range(0, len(x), batch)])


def train(x, y, x_valid, y_valid, hidden=32, rate=3e-3, epochs=40, patience=5, seed=35, batch=1024):
    torch.set_num_threads(THREADS)
    torch.manual_seed(seed)
    torch.use_deterministic_algorithms(True)
    order = np.random.default_rng(seed)
    net = Net(x.shape[2], hidden)
    optimizer = torch.optim.AdamW(net.parameters(), lr=rate, weight_decay=1e-3)
    loss = torch.nn.BCEWithLogitsLoss()
    history, best, best_state, started = [], -1, None, time.perf_counter()
    for epoch in range(1, epochs + 1):
        net.train()
        total = 0
        for index in np.array_split(order.permutation(len(x)), len(x) // batch):
            optimizer.zero_grad()
            value = loss(net(torch.from_numpy(x[index])), torch.from_numpy(y[index]).float())
            value.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(), 1)
            optimizer.step()
            total += value.item() * len(index)
        score = predict(net, x_valid)
        history.append({"epoch": epoch, "train_loss": total / len(x), "valid_loss": log_loss(y_valid, score), "valid_pr": average_precision_score(y_valid, score)})
        if history[-1]["valid_pr"] > best:
            best, best_state = history[-1]["valid_pr"], copy.deepcopy(net.state_dict())
        elif epoch - max(history, key=lambda h: h["valid_pr"])["epoch"] >= patience:
            break
    net.load_state_dict(best_state)
    return net, history, time.perf_counter() - started
