// proposal.html의 첫 화면을 그리기 전에 실행한다. 이 표시가 없으면 나머지 스크립트를 다 받을 때까지
// /proposal.html#review에서도 과제 평가가 먼저 보인다. 화면은 style.css가 바꾸고, 표시는 proposal.js의 activateTab이 지운다.
if (location.hash === '#review') document.documentElement.dataset.start = 'review';
