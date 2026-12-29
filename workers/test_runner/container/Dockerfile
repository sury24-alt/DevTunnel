# Contains the browsers that this version of Playwright needs.
FROM mcr.microsoft.com/playwright/python:v1.66.1-noble
RUN pip install --no-cache-dir --break-system-packages playwright==1.66.1 pytest==9.2.0 pytest-playwright==0.10.0
COPY guest.py conftest.py /runner/
ENV HOME=/tmp PYTHONDONTWRITEBYTECODE=1
ENTRYPOINT ["python3", "/runner/guest.py"]
